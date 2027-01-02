import {
  authoritativeCapabilities,
  type AppState,
  type Microcontroller,
  type VirtualPin,
  type WidgetType,
} from '@ruangkit/contracts';
import { formatDeviceMetricMeta } from '../../shared/utils/deviceMetricHelpers.ts';

export type WidgetCatalogCategory = 'all' | 'overview' | 'controls' | 'sensors' | 'shortcuts';

export interface WidgetTypeMeta {
  type: WidgetType;
  label: string;
  description: string;
  category: 'controls' | 'sensors';
  capabilityHint: string;
  supportsUnit: boolean;
  supportsRange: boolean;
}

export interface CompatibleWidgetSource {
  mcuId: string;
  mcuName: string;
  online: boolean;
  pin: string;
  label: string;
  dataType: VirtualPin['dataType'];
  direction: VirtualPin['direction'];
  unit?: string;
  min?: number;
  max?: number;
  capabilityLabel: string;
}

export const WIDGET_CATALOG_CATEGORIES: readonly { id: WidgetCatalogCategory; label: string }[] = [
  { id: 'all', label: 'All' },
  { id: 'overview', label: 'Overview' },
  { id: 'controls', label: 'Controls' },
  { id: 'sensors', label: 'Sensors' },
  { id: 'shortcuts', label: 'Shortcuts' },
];

export const OVERVIEW_CARD_CATALOG: readonly { id: string; label: string }[] = [
  { id: 'hero', label: 'Home Climate Hero' },
  { id: 'power_load', label: 'Power Load' },
  { id: 'power_consumption', label: 'Power Consumption' },
  { id: 'indoor_climate', label: 'Indoor Climate' },
  { id: 'air_moisture', label: 'Air Moisture' },
  { id: 'active_nodes', label: 'Active Nodes' },
  { id: 'grid_voltage', label: 'Grid Voltage' },
  { id: 'telemetry_trend', label: 'Telemetry Trend' },
  { id: 'air_co2', label: 'Air CO₂' },
];

export const WIDGET_TYPE_CATALOG: readonly WidgetTypeMeta[] = [
  {
    type: 'toggle',
    label: 'Toggle Switch',
    description: 'On/off control.',
    category: 'controls',
    capabilityHint: 'Requires a writable on/off output',
    supportsUnit: false,
    supportsRange: false,
  },
  {
    type: 'slider',
    label: 'Range Slider',
    description: 'Numeric control.',
    category: 'controls',
    capabilityHint: 'Requires a writable numeric output',
    supportsUnit: true,
    supportsRange: true,
  },
  {
    type: 'button',
    label: 'Push Trigger',
    description: 'One-tap trigger.',
    category: 'controls',
    capabilityHint: 'Requires a writable output',
    supportsUnit: false,
    supportsRange: false,
  },
  {
    type: 'gauge',
    label: 'Progress Gauge',
    description: 'Numeric gauge.',
    category: 'sensors',
    capabilityHint: 'Works with any numeric sensor or output',
    supportsUnit: true,
    supportsRange: true,
  },
  {
    type: 'value',
    label: 'Value Readout',
    description: 'Live value.',
    category: 'sensors',
    capabilityHint: 'Works with any connected hub reading',
    supportsUnit: true,
    supportsRange: false,
  },
];

export function getWidgetTypeMeta(type: WidgetType): WidgetTypeMeta {
  return WIDGET_TYPE_CATALOG.find((entry) => entry.type === type) ?? WIDGET_TYPE_CATALOG[0];
}

function isWritablePin(pin: VirtualPin): boolean {
  return pin.direction === 'output' || pin.direction === 'bidirectional';
}

function isNumericPin(pin: VirtualPin): boolean {
  return pin.dataType === 'integer' || pin.dataType === 'float';
}

export function isPinCompatibleWithWidgetType(pin: VirtualPin, type: WidgetType): boolean {
  switch (type) {
    case 'toggle':
      return isWritablePin(pin) && pin.dataType === 'boolean';
    case 'slider':
      return isWritablePin(pin) && isNumericPin(pin);
    case 'button':
      return isWritablePin(pin);
    case 'gauge':
      return isNumericPin(pin);
    case 'value':
      return true;
  }
}

export function formatPinCapability(pin: VirtualPin): string {
  const directionLabel =
    pin.direction === 'input'
      ? 'Read-only'
      : pin.direction === 'output'
        ? 'Writable'
        : 'Read & write';
  const typeLabel =
    pin.dataType === 'boolean'
      ? 'On/Off'
      : pin.dataType === 'integer' || pin.dataType === 'float'
        ? 'Number'
        : 'Text';
  return `${directionLabel} · ${typeLabel}`;
}

export function getCompatibleWidgetSources(
  state: Pick<AppState, 'microcontrollers'> & Partial<Pick<AppState, 'devices'>>,
  type: WidgetType
): CompatibleWidgetSource[] {
  const sources: CompatibleWidgetSource[] = [];
  for (const mcu of state.microcontrollers as Microcontroller[]) {
    for (const pin of mcu.pins) {
      if (!isPinCompatibleWithWidgetType(pin, type)) continue;
      sources.push({
        mcuId: mcu.id,
        mcuName: mcu.name,
        online: mcu.online,
        pin: pin.pin,
        label: pin.label || pin.pin,
        dataType: pin.dataType,
        direction: pin.direction,
        unit: pin.unit,
        min: pin.min,
        max: pin.max,
        capabilityLabel: formatPinCapability(pin),
      });
    }
  }
  if (type === 'gauge' || type === 'value') {
    for (const device of state.devices ?? []) {
      const seenKeys = new Set<string>();
      const caps = authoritativeCapabilities(device);
      if (caps) {
        for (const cap of caps) {
          seenKeys.add(cap.id);
          const isProperty = cap.kind === undefined || cap.kind === 'property';
          if (!isProperty || cap.access === 'write_only') continue;
          if (cap.valueType !== 'number' && cap.valueType !== 'integer') continue;
          const meta = formatDeviceMetricMeta(cap.id);
          sources.push({
            mcuId: `device:${device.id}`,
            mcuName: device.name,
            online: device.online,
            pin: `metric:${cap.id}`,
            label: meta.label,
            dataType: cap.valueType === 'integer' ? 'integer' : 'float',
            direction: 'input',
            unit: cap.unit,
            min: cap.min,
            max: cap.max,
            capabilityLabel: 'Device sensor · Number',
          });
        }
      }
      if (device.metrics) {
        for (const [key, val] of Object.entries(device.metrics)) {
          if (seenKeys.has(key) || typeof val !== 'number' || !Number.isFinite(val)) continue;
          const meta = formatDeviceMetricMeta(key);
          sources.push({
            mcuId: `device:${device.id}`,
            mcuName: device.name,
            online: device.online,
            pin: `metric:${key}`,
            label: meta.label,
            dataType: 'float',
            direction: 'input',
            unit: meta.unit,
            capabilityLabel: 'Device sensor · Number',
          });
        }
      }
    }
  }
  return sources;
}

export function encodeSourceKey(mcuId: string, pin: string): string {
  return `${mcuId}\u0000${pin}`;
}

export function matchesCatalogSearch(query: string, ...fields: Array<string | undefined>): boolean {
  const normalized = query.trim().toLowerCase();
  if (!normalized) return true;
  return fields.some((field) => field?.toLowerCase().includes(normalized));
}

export function parseRangeOverrides(
  minRaw: string,
  maxRaw: string
): { ok: true; min?: number; max?: number } | { ok: false; error: string } {
  const minTrimmed = minRaw.trim();
  const maxTrimmed = maxRaw.trim();
  const min = minTrimmed === '' ? undefined : Number(minTrimmed);
  const max = maxTrimmed === '' ? undefined : Number(maxTrimmed);
  if (min !== undefined && !Number.isFinite(min)) {
    return { ok: false, error: 'Minimum value must be a valid number.' };
  }
  if (max !== undefined && !Number.isFinite(max)) {
    return { ok: false, error: 'Maximum value must be a valid number.' };
  }
  if (min !== undefined && max !== undefined && max <= min) {
    return { ok: false, error: 'Maximum value must be greater than minimum.' };
  }
  return { ok: true, min, max };
}
