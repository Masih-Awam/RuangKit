import { authoritativeCapabilities, type Device, type WidgetType } from '@ruangkit/contracts';

const DEFAULT_METRIC_UNITS: Record<string, { label: string; unit?: string }> = {
  temperature: { label: 'Temperature', unit: '°C' },
  humidity: { label: 'Humidity', unit: '%' },
  watt: { label: 'Power', unit: 'W' },
  power: { label: 'Power', unit: 'W' },
  power_consumption: { label: 'Power', unit: 'W' },
  voltage: { label: 'Voltage', unit: 'V' },
  current: { label: 'Current', unit: 'A' },
  kwh: { label: 'Energy', unit: 'kWh' },
  energy: { label: 'Energy', unit: 'kWh' },
  battery: { label: 'Battery', unit: '%' },
  battery_percentage: { label: 'Battery', unit: '%' },
  co2: { label: 'CO₂', unit: 'ppm' },
  pm25: { label: 'PM2.5', unit: 'µg/m³' },
  lux: { label: 'Illuminance', unit: 'lx' },
};

export function formatDeviceMetricMeta(key: string): { label: string; unit?: string } {
  const known = DEFAULT_METRIC_UNITS[key.toLowerCase()];
  if (known) return known;
  return { label: key.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase()) };
}

export interface ResolvedDeviceMetric {
  available: boolean;
  incompatible?: boolean;
  value: number | string | boolean | undefined;
  unit?: string;
  min?: number;
  max?: number;
}

export function resolveDeviceMetricValue(
  device: Device | undefined,
  metricKey: string,
  widgetType?: WidgetType
): ResolvedDeviceMetric {
  if (!device) {
    return { available: false, value: undefined };
  }
  const caps = authoritativeCapabilities(device);
  const rawVal = device.metrics?.[metricKey as keyof NonNullable<Device['metrics']>];

  if (caps) {
    const cap = caps.find((c) => c.id === metricKey);
    if (!cap) {
      // If device has authoritative capabilities and metricKey is not in caps nor in raw metrics, it is unavailable.
      if (rawVal === undefined) {
        return { available: false, value: undefined };
      }
      // Unlisted legacy metric on a device with caps: validate finite number/boolean/string without inferring units.
      const validRaw =
        typeof rawVal === 'number'
          ? Number.isFinite(rawVal)
          : typeof rawVal === 'string' || typeof rawVal === 'boolean';
      if (widgetType === 'gauge' && (typeof rawVal !== 'number' || !Number.isFinite(rawVal))) {
        return { available: true, incompatible: true, value: undefined };
      }
      return { available: true, value: validRaw ? rawVal : undefined };
    }

    const isProperty = cap.kind === undefined || cap.kind === 'property';
    const isReadable = cap.access !== 'write_only';
    const isNumericCap = cap.valueType === 'number' || cap.valueType === 'integer';
    if (!isProperty || !isReadable || (widgetType === 'gauge' && !isNumericCap)) {
      return {
        available: true,
        incompatible: true,
        value: undefined,
        unit: cap.unit,
        min: cap.min,
        max: cap.max,
      };
    }

    const validValue =
      typeof rawVal === 'number'
        ? Number.isFinite(rawVal)
        : typeof rawVal === 'string' || typeof rawVal === 'boolean';
    return {
      available: true,
      value: validValue ? rawVal : undefined,
      unit: cap.unit,
      min: cap.min,
      max: cap.max,
    };
  }

  if (rawVal === undefined) {
    return { available: false, value: undefined };
  }
  if (widgetType === 'gauge' && (typeof rawVal !== 'number' || !Number.isFinite(rawVal))) {
    return { available: true, incompatible: true, value: undefined };
  }
  const validLegacy =
    typeof rawVal === 'number'
      ? Number.isFinite(rawVal)
      : typeof rawVal === 'string' || typeof rawVal === 'boolean';
  return {
    available: true,
    value: validLegacy ? rawVal : undefined,
    unit: formatDeviceMetricMeta(metricKey).unit,
  };
}
