import type { AppState, HistorySelectionEntryInput } from '@ruangkit/contracts';
import {
  isBuiltinCardId,
  parseDynamicCardId,
  type DashboardCardId,
} from './dashboardLayoutModel.ts';

function addUnique(
  out: HistorySelectionEntryInput[],
  seen: Set<string>,
  entry: HistorySelectionEntryInput
): void {
  const key = `${entry.targetType}\u0000${entry.targetId}\u0000${entry.propertyKey}\u0000${entry.endpoint ?? ''}`;
  if (seen.has(key)) return;
  seen.add(key);
  out.push(entry);
}

/**
 * Derives readable numeric history sources strictly from committed dashboard `visibleCards`.
 * Draft cards, room filters, and non-numeric/write-only targets are never included.
 */
export function deriveHistorySelectionFromVisibleCards(
  visibleCards: readonly DashboardCardId[],
  state: AppState | null | undefined
): HistorySelectionEntryInput[] {
  if (!state) return [];
  const out: HistorySelectionEntryInput[] = [];
  const seen = new Set<string>();

  const meterDevices = state.devices.filter(
    (d) => d.category === 'meters' || typeof d.wattage === 'number' || typeof d.metrics?.watt === 'number'
  );
  const voltDevice =
    state.devices.find((d) => d.category === 'meters' && Number(d.metrics?.volt) > 0) ??
    state.devices.find((d) => Number(d.metrics?.volt) > 0) ??
    state.devices.find((d) => d.category === 'meters');
  const sensorDevice = state.devices.find((d) => d.category === 'sensors');

  for (const cardId of visibleCards) {
    if (isBuiltinCardId(cardId)) {
      switch (cardId) {
        case 'power_load':
        case 'power_consumption':
        case 'telemetry_trend':
          for (const d of meterDevices) {
            addUnique(out, seen, { targetType: 'device', targetId: d.id, propertyKey: 'wattage' });
          }
          break;
        case 'grid_voltage':
          if (voltDevice && typeof voltDevice.metrics?.volt === 'number') {
            addUnique(out, seen, { targetType: 'device', targetId: voltDevice.id, propertyKey: 'volt' });
          }
          break;
        case 'indoor_climate':
          if (sensorDevice && typeof sensorDevice.metrics?.temperature === 'number') {
            addUnique(out, seen, { targetType: 'device', targetId: sensorDevice.id, propertyKey: 'temperature' });
          } else if (state.thermostat.mcuId && state.thermostat.virtualPin) {
            addUnique(out, seen, {
              targetType: 'virtualPin',
              targetId: state.thermostat.mcuId,
              propertyKey: state.thermostat.virtualPin,
            });
          }
          break;
        case 'air_moisture':
          if (sensorDevice && typeof sensorDevice.metrics?.humidity === 'number') {
            addUnique(out, seen, { targetType: 'device', targetId: sensorDevice.id, propertyKey: 'humidity' });
          }
          break;
        case 'air_co2':
          if (sensorDevice && typeof sensorDevice.metrics?.co2 === 'number') {
            addUnique(out, seen, { targetType: 'device', targetId: sensorDevice.id, propertyKey: 'co2' });
          }
          break;
        default:
          break;
      }
      continue;
    }

    const parsed = parseDynamicCardId(cardId);
    if (!parsed) continue;
    if (parsed.kind === 'widget') {
      const widget = state.widgets.find((w) => w.id === parsed.entityId);
      if (!widget || !widget.mcuId || !widget.virtualPin) continue;
      if (widget.type === 'toggle' || widget.type === 'button') continue;
      const mcu = state.microcontrollers.find((m) => m.id === widget.mcuId);
      const pin = mcu?.pins.find((p) => p.pin === widget.virtualPin);
      if (pin && (pin.direction === 'output' || (pin.dataType !== 'integer' && pin.dataType !== 'float'))) {
        continue;
      }
      addUnique(out, seen, {
        targetType: 'virtualPin',
        targetId: widget.mcuId,
        propertyKey: widget.virtualPin,
      });
    } else if (parsed.kind === 'device') {
      const dev = state.devices.find((d) => d.id === parsed.entityId);
      if (!dev) continue;
      if (dev.category === 'meters' || typeof dev.wattage === 'number' || typeof dev.metrics?.watt === 'number') {
        addUnique(out, seen, { targetType: 'device', targetId: dev.id, propertyKey: 'wattage' });
      }
      for (const prop of ['volt', 'temperature', 'humidity', 'co2'] as const) {
        const val = dev.metrics?.[prop];
        if (typeof val === 'number' && Number.isFinite(val)) {
          addUnique(out, seen, { targetType: 'device', targetId: dev.id, propertyKey: prop });
        }
      }
    }
  }

  return out;
}
