import { authoritativeCapabilities, type Device } from '@ruangkit/contracts';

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

export function resolveDeviceMetricValue(
  device: Device | undefined,
  metricKey: string
): { value: number | string | boolean | undefined; unit?: string; min?: number; max?: number } {
  if (!device) return { value: undefined };
  const caps = authoritativeCapabilities(device);
  const cap = caps?.find((c) => c.id === metricKey);
  const rawVal = device.metrics?.[metricKey as keyof NonNullable<Device['metrics']>];
  const value =
    typeof rawVal === 'number' || typeof rawVal === 'string' || typeof rawVal === 'boolean'
      ? rawVal
      : undefined;
  return {
    value,
    unit: cap?.unit ?? formatDeviceMetricMeta(metricKey).unit,
    min: cap?.min,
    max: cap?.max,
  };
}
