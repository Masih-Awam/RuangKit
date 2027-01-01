import type { ActivityLog, AppState, Device } from '@ruangkit/contracts';
import type { IHistoryRepository, ObservedHistorySample } from './ports.ts';

export interface HistoryObservationScope {
  coreId?: string;
  targetIds?: ReadonlySet<string>;
  observedKeys?: ReadonlySet<string>;
  observedKeysByTarget?: ReadonlyMap<string, ReadonlySet<string>>;
  timestampsByTarget?: ReadonlyMap<string, string>;
}

export function recordTopActivityIfNew(
  historyRepo: IHistoryRepository | undefined,
  userId: string,
  prevTopLogId: string | undefined,
  nextTopLog: ActivityLog | undefined
): void {
  if (!historyRepo?.recordActivity || !nextTopLog || nextTopLog.id === prevTopLogId) return;
  void historyRepo.recordActivity({
    bucketTimeIso: nextTopLog.timestamp,
    ownerId: userId,
    eventId: nextTopLog.id,
    kind: nextTopLog.source,
    title: nextTopLog.deviceOrPlace,
    detail: nextTopLog.sourceDetail,
    outcome: nextTopLog.statusLabel,
    badgeTone: nextTopLog.badgeTone,
    roomName: nextTopLog.roomName,
    traceId: nextTopLog.traceparent,
    sourceId: nextTopLog.roomName,
  }).catch((err) => {
    console.error('Activity history recording failed:', err instanceof Error ? err.message : String(err));
  });
}

function resolveAdapterMode(dev: Device): string {
  return dev.protocol || 'mqtt';
}

function readKwhCounter(dev: Device): number | undefined {
  const metrics = dev.metrics;
  if (!metrics) return undefined;
  for (const key of ['kwh', 'energy', 'energy_total']) {
    const val = metrics[key];
    if (typeof val === 'number' && Number.isFinite(val)) return val;
  }
  return undefined;
}

/**
 * Extracts only freshly observed numeric samples matching `scope` and valid observation timestamps.
 * Never resamples un-observed devices or invents timestamps when none were observed.
 */
export function extractObservedHistorySamples(
  after: AppState,
  observedAtIso: string,
  coreId?: string,
  scope?: HistoryObservationScope
): ObservedHistorySample[] {
  const samples: ObservedHistorySample[] = [];
  const effectiveCoreId = scope?.coreId ?? coreId;

  for (const dev of after.devices) {
    if (effectiveCoreId && dev.coreId && dev.coreId !== effectiveCoreId) continue;
    const targetIds = scope?.targetIds;
    if (
      targetIds &&
      !targetIds.has(dev.id) &&
      !(dev.tuyaDeviceId && targetIds.has(dev.tuyaDeviceId)) &&
      !(dev.ieeeAddress && targetIds.has(dev.ieeeAddress))
    ) {
      continue;
    }

    const ts =
      scope?.timestampsByTarget?.get(dev.id) ||
      (dev.tuyaDeviceId ? scope?.timestampsByTarget?.get(dev.tuyaDeviceId) : undefined) ||
      observedAtIso ||
      dev.lastSeen;
    if (!ts || !Number.isFinite(Date.parse(ts))) continue;

    const perTargetKeys =
      scope?.observedKeysByTarget?.get(dev.id) ??
      (dev.tuyaDeviceId ? scope?.observedKeysByTarget?.get(dev.tuyaDeviceId) : undefined) ??
      scope?.observedKeys;
    const adapterMode = resolveAdapterMode(dev);
    const kwhCounter = readKwhCounter(dev);

    if (typeof dev.wattage === 'number' && Number.isFinite(dev.wattage)) {
      const wattObserved =
        !perTargetKeys ||
        perTargetKeys.size === 0 ||
        perTargetKeys.has('wattage') ||
        perTargetKeys.has('watt') ||
        perTargetKeys.has('power') ||
        perTargetKeys.has('cur_power');
      if (wattObserved) {
        samples.push({
          targetType: 'device',
          coreId: dev.coreId ?? '',
          adapterMode,
          targetId: dev.id,
          propertyKey: 'wattage',
          value: dev.wattage,
          ...(kwhCounter !== undefined ? { kwhCounter } : {}),
          observedAtIso: ts,
        });
      }
    }

    for (const [key, val] of Object.entries(dev.metrics ?? {})) {
      if (typeof val !== 'number' || !Number.isFinite(val)) continue;
      if (perTargetKeys && perTargetKeys.size > 0 && !perTargetKeys.has(key)) continue;
      samples.push({
        targetType: 'device',
        coreId: dev.coreId ?? '',
        adapterMode,
        targetId: dev.id,
        propertyKey: key,
        value: val,
        ...(kwhCounter !== undefined && (key === 'watt' || key === 'power' || key === 'wattage')
          ? { kwhCounter }
          : {}),
        observedAtIso: ts,
      });
    }
  }

  for (const mcu of after.microcontrollers) {
    if (effectiveCoreId && mcu.coreId && mcu.coreId !== effectiveCoreId) continue;
    if (scope?.targetIds && !scope.targetIds.has(mcu.id)) continue;

    const perTargetKeys = scope?.observedKeysByTarget?.get(mcu.id) ?? scope?.observedKeys;
    const adapterMode = mcu.boardModel === 'Zigbee2MQTT' ? 'zigbee' : 'mqtt';

    for (const pin of mcu.pins) {
      if (typeof pin.value !== 'number' || !Number.isFinite(pin.value)) continue;
      if (perTargetKeys && perTargetKeys.size > 0 && !perTargetKeys.has(pin.pin)) continue;
      const ts = scope?.timestampsByTarget?.get(mcu.id) || observedAtIso || pin.lastUpdated;
      if (!ts || !Number.isFinite(Date.parse(ts))) continue;

      samples.push({
        targetType: 'virtualPin',
        coreId: mcu.coreId ?? '',
        adapterMode,
        targetId: mcu.id,
        propertyKey: pin.pin,
        value: pin.value,
        observedAtIso: ts,
      });
    }
  }

  return samples;
}
