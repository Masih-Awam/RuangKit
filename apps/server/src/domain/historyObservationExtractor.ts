import type { ActivityLog, AppState, Device } from '@ruangkit/contracts';
import type { IHistoryRepository, ObservedHistorySample } from './ports.ts';

export interface HistoryObservationScope {
  coreId?: string;
  targetIds?: ReadonlySet<string>;
  observedKeys?: ReadonlySet<string>;
  observedKeysByTarget?: ReadonlyMap<string, ReadonlySet<string>>;
  timestampsByTarget?: ReadonlyMap<string, string>;
}

const WATT_KEYS = new Set(['wattage', 'watt', 'power', 'cur_power']);
const KWH_KEYS = new Set(['kwh', 'energy', 'energy_total']);

export function recordTopActivityIfNew(
  historyRepo: IHistoryRepository | undefined,
  userId: string,
  prevTopLogId: string | undefined,
  nextLogs: readonly ActivityLog[]
): void {
  if (!historyRepo?.recordActivity || nextLogs.length === 0) return;
  for (const log of nextLogs) {
    if (log.id === prevTopLogId) break;
    void historyRepo.recordActivity({
      bucketTimeIso: log.timestamp,
      ownerId: userId,
      eventId: log.id,
      kind: log.source,
      title: log.deviceOrPlace,
      detail: log.sourceDetail,
      outcome: log.statusLabel,
      badgeTone: log.badgeTone,
      roomName: log.roomName,
      traceId: log.traceparent,
      sourceId: log.roomName,
    }).catch((err) => {
      console.error('Activity history recording failed:', err instanceof Error ? err.message : String(err));
    });
  }
}

export function resolveDeviceAdapterMode(dev: Device): string {
  if (dev.protocol === 'tuya_cloud' || dev.tuyaSource === 'cloud' || dev.tuyaMode === 'cloud') {
    return 'tuya_cloud';
  }
  if (dev.protocol === 'tuya_local' || dev.tuyaSource === 'local' || dev.tuyaMode === 'local') {
    return 'tuya_local';
  }
  return dev.protocol || 'mqtt';
}

export function resolveDeviceCoreId(dev: Device): string {
  return dev.coreId ?? dev.tuyaCanonicalCoreId ?? '';
}

function resolveObservedEndpoint(dev: Device, prop: string): string | null {
  const caps = [...(dev.capabilities ?? []), ...(dev.tuyaCapabilities ?? [])];
  const matching = caps.filter((c) => c.id === prop);
  if (matching.length === 0) return '';
  if (matching.length === 1) return matching[0]?.endpoint ?? '';
  // Multiple capabilities share the same property ID across endpoints: ambiguous without explicit endpoint.
  return null;
}

function readObservedKwhCounter(dev: Device, observedKeys: ReadonlySet<string>): number | undefined {
  const metrics = dev.metrics;
  if (!metrics) return undefined;
  for (const key of KWH_KEYS) {
    if (!observedKeys.has(key)) continue;
    const val = metrics[key];
    if (typeof val === 'number' && Number.isFinite(val)) return val;
  }
  return undefined;
}

function readObservedMetricWatts(dev: Device, observedKeys: ReadonlySet<string>): { key: string; value: number } | undefined {
  const metrics = dev.metrics;
  if (!metrics) return undefined;
  for (const key of WATT_KEYS) {
    if (!observedKeys.has(key)) continue;
    const val = metrics[key];
    if (typeof val === 'number' && Number.isFinite(val)) return { key, value: val };
  }
  return undefined;
}

/**
 * Extracts only freshly observed numeric samples matching `scope` and valid fresh observation timestamps.
 * Never falls back to cached `lastSeen`/`lastUpdated` or un-scoped device state.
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
    const devCoreId = resolveDeviceCoreId(dev);
    if (effectiveCoreId && devCoreId && devCoreId !== effectiveCoreId) continue;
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
      observedAtIso;
    if (!ts || !Number.isFinite(Date.parse(ts))) continue;

    const perTargetKeys =
      scope?.observedKeysByTarget?.get(dev.id) ??
      (dev.tuyaDeviceId ? scope?.observedKeysByTarget?.get(dev.tuyaDeviceId) : undefined) ??
      scope?.observedKeys;
    if (!perTargetKeys || perTargetKeys.size === 0) continue;

    const adapterMode = resolveDeviceAdapterMode(dev);
    const kwhCounter = readObservedKwhCounter(dev, perTargetKeys);
    const wattObserved = [...WATT_KEYS].some((k) => perTargetKeys.has(k));
    const metricWatt = readObservedMetricWatts(dev, perTargetKeys);
    const observedWatts =
      typeof dev.wattage === 'number' && Number.isFinite(dev.wattage)
        ? dev.wattage
        : metricWatt?.value;

    if (wattObserved && observedWatts !== undefined) {
      const wattCapKey = metricWatt?.key ?? ([...WATT_KEYS].find((k) => perTargetKeys.has(k)) ?? 'wattage');
      const ep = resolveObservedEndpoint(dev, wattCapKey) ?? resolveObservedEndpoint(dev, 'wattage');
      if (ep !== null) {
        samples.push({
          targetType: 'device',
          coreId: devCoreId,
          adapterMode,
          targetId: dev.id,
          propertyKey: 'wattage',
          endpoint: ep,
          value: observedWatts,
          ...(kwhCounter !== undefined ? { kwhCounter } : {}),
          observedAtIso: ts,
        });
      }
    } else if (kwhCounter !== undefined) {
      const kwhCapKey = [...KWH_KEYS].find((k) => perTargetKeys.has(k)) ?? 'kwh';
      const ep = resolveObservedEndpoint(dev, kwhCapKey) ?? resolveObservedEndpoint(dev, 'kwh');
      if (ep !== null) {
        samples.push({
          targetType: 'device',
          coreId: devCoreId,
          adapterMode,
          targetId: dev.id,
          propertyKey: 'kwh',
          endpoint: ep,
          value: kwhCounter,
          kwhCounter,
          observedAtIso: ts,
        });
      }
    }

    for (const [key, val] of Object.entries(dev.metrics ?? {})) {
      if (typeof val !== 'number' || !Number.isFinite(val)) continue;
      if (!perTargetKeys.has(key)) continue;
      if (WATT_KEYS.has(key) || KWH_KEYS.has(key)) continue;
      const ep = resolveObservedEndpoint(dev, key);
      if (ep === null) continue;
      samples.push({
        targetType: 'device',
        coreId: devCoreId,
        adapterMode,
        targetId: dev.id,
        propertyKey: key,
        endpoint: ep,
        value: val,
        observedAtIso: ts,
      });
    }
  }

  for (const mcu of after.microcontrollers) {
    if (effectiveCoreId && mcu.coreId && mcu.coreId !== effectiveCoreId) continue;
    if (scope?.targetIds && !scope.targetIds.has(mcu.id)) continue;

    const perTargetKeys = scope?.observedKeysByTarget?.get(mcu.id) ?? scope?.observedKeys;
    if (!perTargetKeys || perTargetKeys.size === 0) continue;

    const ts = scope?.timestampsByTarget?.get(mcu.id) || observedAtIso;
    if (!ts || !Number.isFinite(Date.parse(ts))) continue;

    const adapterMode = mcu.boardModel === 'Zigbee2MQTT' ? 'zigbee' : 'mqtt';

    for (const pin of mcu.pins) {
      if (typeof pin.value !== 'number' || !Number.isFinite(pin.value)) continue;
      if (!perTargetKeys.has(pin.pin)) continue;

      samples.push({
        targetType: 'virtualPin',
        coreId: mcu.coreId ?? '',
        adapterMode,
        targetId: mcu.id,
        propertyKey: pin.pin,
        endpoint: '',
        value: pin.value,
        observedAtIso: ts,
      });
    }
  }

  return samples;
}
