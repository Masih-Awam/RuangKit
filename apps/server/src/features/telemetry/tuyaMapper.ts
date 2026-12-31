import { createTraceparent, nowIso } from '@ruangkit/contracts';
import type {
  AppState,
  Device,
  DeviceCategory,
  MqttPacketLog,
  TuyaLocalVersion,
  TuyaMappedCapability,
} from '@ruangkit/contracts';
import type {
  CoreStateSnapshot,
  CoreZigbeeDeviceEvent,
  TuyaCloudDeviceSnapshot,
  TuyaCloudEvent,
  TuyaCloudStatusItem,
  TuyaLocalDataEvent,
} from '../../domain/ports.ts';
import { ingestMqttPacketIntoState } from './telemetryMappers.ts';
import { deviceRemovalKey } from '@ruangkit/contracts';
const CATEGORY_MAP: Record<string, DeviceCategory> = {
  dj: 'lighting',
  dd: 'lighting',
  xdd: 'lighting',
  fwd: 'lighting',
  dc: 'lighting',
  cz: 'switches',
  pc: 'switches',
  kg: 'switches',
  tdq: 'switches',
  kt: 'climate',
  wk: 'climate',
  cl: 'blinds',
  wsdcg: 'sensors',
  mcs: 'sensors',
  pir: 'sensors',
  co2bj: 'sensors',
  pm25: 'sensors',
  dlq: 'meters',
};
const SWITCH_CODE_PRIORITY = ['switch_1', 'switch_led', 'switch', 'power', 'switch_all'];
function verifiedCanonicalId(value: unknown): string | undefined {
  return typeof value === 'string' && /^d_[A-Za-z0-9_-]+$/.test(value) ? value : undefined;
}
function sanitizeCapabilities(input: unknown): TuyaMappedCapability[] {
  if (!Array.isArray(input)) return [];
  const out: TuyaMappedCapability[] = [];
  for (const raw of input) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue;
    const item = raw as Record<string, unknown>;
    if (typeof item.id !== 'string' || !item.id.trim()) continue;
    if (typeof item.access !== 'string' || typeof item.valueType !== 'string') continue;
    const cap: TuyaMappedCapability = {
      id: item.id.trim(),
      access: item.access,
      valueType: item.valueType,
    };
    if (typeof item.endpoint === 'string') cap.endpoint = item.endpoint;
    if (typeof item.kind === 'string') cap.kind = item.kind;
    if (typeof item.deviceClass === 'string') cap.deviceClass = item.deviceClass;
    if (typeof item.displayName === 'string') cap.displayName = item.displayName;
    if (typeof item.unit === 'string') cap.unit = item.unit;
    if (typeof item.min === 'number' && Number.isFinite(item.min)) cap.min = item.min;
    if (typeof item.max === 'number' && Number.isFinite(item.max)) cap.max = item.max;
    if (typeof item.step === 'number' && Number.isFinite(item.step)) cap.step = item.step;
    if (Array.isArray(item.enum)) {
      cap.enum = item.enum.filter((entry): entry is string | number | boolean =>
        typeof entry === 'string' || typeof entry === 'number' || typeof entry === 'boolean'
      );
    }
    if (Array.isArray(item.fields)) {
      cap.fields = item.fields.filter((entry): entry is string => typeof entry === 'string');
    }
    out.push(cap);
  }
  return out;
}

export function mapTuyaCategory(tuyaCat: string): DeviceCategory {
  return CATEGORY_MAP[tuyaCat.toLowerCase()] ?? 'switches';
}

function round(val: number, decimals = 2): number {
  const factor = 10 ** decimals;
  return Math.round(val * factor) / factor;
}

export function extractMetricsFromCloudStatus(
  status: TuyaCloudStatusItem[] | null | undefined
): {
  isOn?: boolean;
  dpCode?: string;
  level?: number;
  wattage?: number;
  metrics: Record<string, number | boolean | string>;
} {
  const metrics: Record<string, number | boolean | string> = {};
  let isOn: boolean | undefined;
  let dpCode: string | undefined;
  let level: number | undefined;
  let wattage: number | undefined;

  if (!Array.isArray(status)) {
    return { isOn, dpCode, level, wattage, metrics };
  }

  for (const item of status) {
    if (!item || typeof item !== 'object' || typeof item.code !== 'string') {
      continue;
    }
    if (
      typeof item.value === 'number' ||
      typeof item.value === 'boolean' ||
      typeof item.value === 'string'
    ) {
      metrics[item.code] = item.value;
    }
    if (typeof item.value === 'boolean' && SWITCH_CODE_PRIORITY.includes(item.code)) {
      if (isOn === undefined || item.code === 'switch_1' || item.code === 'switch_led') {
        isOn = item.value;
        dpCode = item.code;
      }
    } else if (typeof item.value === 'boolean' && item.code.startsWith('switch') && !dpCode) {
      isOn = item.value;
      dpCode = item.code;
    }

    if (item.code === 'cur_power' && typeof item.value === 'number') {
      wattage = round(item.value / 10, 1);
      metrics.watt = wattage;
    }
    if (item.code === 'cur_voltage' && typeof item.value === 'number') {
      metrics.volt = round(item.value / 10, 1);
    }
    if (item.code === 'cur_current' && typeof item.value === 'number') {
      metrics.amp = round(item.value / 1000, 3);
    }
    if ((item.code === 'bright_value_v2' || item.code === 'bright_value') && typeof item.value === 'number') {
      level = item.code === 'bright_value_v2' ? Math.round((item.value / 1000) * 100) : Math.round((item.value / 255) * 100);
    }
    if ((item.code === 'temp_current' || item.code === 'va_temperature') && typeof item.value === 'number') {
      metrics.temperature = round(item.value / 10, 1);
    }
    if ((item.code === 'humidity_value' || item.code === 'va_humidity') && typeof item.value === 'number') {
      metrics.humidity = round(item.value, 1);
    }
  }

  return { isOn, dpCode, level, wattage, metrics };
}

export function extractMetricsFromLocalDps(dps: Record<string, unknown> | null | undefined): {
  isOn?: boolean;
  dpIndex?: number;
  wattage?: number;
  metrics: Record<string, number | boolean | string>;
} {
  const safeDps = dps && typeof dps === 'object' && !Array.isArray(dps) ? dps : {};
  const metrics: Record<string, number | boolean | string> = {};
  let isOn: boolean | undefined;
  let dpIndex: number | undefined;

  for (const [key, val] of Object.entries(safeDps)) {
    if (typeof val === 'number' || typeof val === 'boolean' || typeof val === 'string') {
      metrics[`dp${key}`] = val;
    }
    if (typeof val === 'boolean' && (key === '1' || key === '20')) {
      isOn = val;
      dpIndex = Number(key);
    }
  }

  if (typeof safeDps['19'] === 'number') {
    metrics.watt = round(safeDps['19'] / 10, 1);
  }
  if (typeof safeDps['20'] === 'number') {
    metrics.volt = round(safeDps['20'] / 10, 1);
  }
  if (typeof safeDps['18'] === 'number') {
    metrics.amp = round(safeDps['18'] / 1000, 3);
  }

  return {
    isOn,
    dpIndex,
    wattage: typeof metrics.watt === 'number' ? metrics.watt : undefined,
    metrics,
  };
}

export function upsertTuyaCloudDevices(
  state: AppState,
  snapshots: TuyaCloudDeviceSnapshot[] | null | undefined,
  hasLocalKey: (deviceId: string) => boolean,
  traceparent = createTraceparent(),
  coreId = state.activeCoreId || 'core-primary'
): AppState {
  if (!Array.isArray(snapshots) || snapshots.length === 0) {
    return state;
  }

  const devices = [...state.devices];

  const removedKeys = new Set(state.removedDeviceKeys || []);
  for (const snap of snapshots) {
    if (!snap || typeof snap !== 'object' || typeof snap.id !== 'string' || !snap.id.trim()) {
      continue;
    }
    const cloudKey = deviceRemovalKey({ coreId, protocol: 'tuya_cloud', tuyaMode: 'cloud', tuyaDeviceId: snap.id });
    if (removedKeys.has(cloudKey)) {
      continue;
    }
    const parsed = extractMetricsFromCloudStatus(snap.status);
    const id = `${coreId}-tuya-${snap.id}`;
    const idx = devices.findIndex(
      (d) => d.coreId === coreId &&
        d.tuyaSource === 'cloud' &&
        d.tuyaMode === 'cloud' &&
        d.protocol === 'tuya_cloud' &&
        (d.id === id || d.tuyaDeviceId === snap.id)
    );
    const prev = idx >= 0 ? devices[idx] : undefined;
    const observedTs = typeof snap.updatedAtIso === 'string' && snap.updatedAtIso
      ? snap.updatedAtIso
      : (prev?.lastSeen ?? '');
    if (prev?.lastSeen && observedTs && observedTs < prev.lastSeen) {
      continue;
    }
    const hadIdConflict = idx === -1 && devices.some((d) => d.id === id);
    const nextId = hadIdConflict ? `${id}-cloud` : (prev?.id ?? id);
    const fallbackName =
      (typeof snap.name === 'string' && snap.name.trim()) ||
      (typeof snap.productName === 'string' && snap.productName.trim()) ||
      `Tuya ${snap.id.slice(-4)}`;
    const safeCategory = typeof snap.category === 'string' ? snap.category : 'switches';

    const nextDev: Device = {
      id: nextId,
      name: prev?.name ?? fallbackName,
      roomId: prev?.roomId ?? state.rooms[0]?.id ?? '',
      category: prev?.category ?? mapTuyaCategory(safeCategory),
      protocol: 'tuya_cloud',
      isOn: parsed.isOn ?? prev?.isOn ?? false,
      isFavorite: prev?.isFavorite ?? true,
      online: Boolean(snap.online),
      wattage: parsed.wattage ?? prev?.wattage ?? 0,
      level: parsed.level ?? prev?.level,
      signalStrength: prev?.signalStrength ?? -48,
      lastSeen: observedTs,
      tuyaDeviceId: snap.id,
      tuyaMode: 'cloud',
      tuyaSource: 'cloud',
      tuyaIrCapable: false,
      tuyaLocalIp: (typeof snap.ip === 'string' && snap.ip) || prev?.tuyaLocalIp,
      tuyaLocalVersion: prev?.tuyaLocalVersion ?? '3.3',
      ...(prev?.tuyaCommand ? { tuyaCommand: prev.tuyaCommand } : {}),
      ...(verifiedCanonicalId(snap.canonicalDeviceId)
        ? {
            tuyaCanonicalDeviceId: verifiedCanonicalId(snap.canonicalDeviceId),
            tuyaCanonicalCoreId: coreId,
            tuyaCapabilities: sanitizeCapabilities(snap.capabilities),
            capabilities: sanitizeCapabilities(snap.capabilities),
          }
        : { tuyaCanonicalDeviceId: undefined, tuyaCapabilities: [], capabilities: [] }),
      tuyaLocalKeySet: Boolean(snap.hasLocalKey || snap.localKey || hasLocalKey(snap.id) || prev?.tuyaLocalKeySet),
      coreId,
      coreManaged: true,
      traceparent,
      metrics: { ...(prev?.metrics ?? {}), ...parsed.metrics },
    };

    if (idx === -1) {
      devices.push(nextDev);
    } else {
      devices[idx] = nextDev;
    }
  }

  return { ...state, devices };
}

export function applyTuyaCloudEventToState(
  state: AppState,
  event: TuyaCloudEvent,
  traceparent = createTraceparent()
): { nextState: AppState; eventLog: MqttPacketLog } {
  const safeStatus = Array.isArray(event.status) ? event.status : [];
  const parsed = extractMetricsFromCloudStatus(safeStatus);
  const ts = event.receivedAtIso || nowIso();
  const coreId = event.coreId;
  if (!coreId) {
    const summary =
      safeStatus
        .filter((s): s is TuyaCloudStatusItem => Boolean(s && typeof s === 'object' && typeof s.code === 'string'))
        .slice(0, 2)
        .map((s) => `${s.code}:${String(s.value)}`)
        .join(' · ') || (event.online === false ? 'offline' : 'online');
    return {
      nextState: state,
      eventLog: {
        id: `tuya-evt-${crypto.randomUUID()}`,
        coreId: '',
        topic: `tuya/cloud/${event.deviceId}`,
        deviceId: `tuya-${event.deviceId}`,
        summary,
        metrics: {},
        traceparent,
        timestamp: ts,
      },
    };
  }

  const devices = state.devices.map((d) => {
    if (
      d.coreId !== coreId ||
      (d.tuyaSource ?? d.tuyaMode) !== 'cloud' ||
      d.tuyaDeviceId !== event.deviceId
    ) return d;
    return {
      ...d,
      online: event.online ?? true,
      isOn: parsed.isOn ?? d.isOn,
      wattage: parsed.wattage ?? d.wattage,
      level: parsed.level ?? d.level,
      coreId,
      coreManaged: true,
      lastSeen: ts,
      traceparent,
      metrics: { ...(d.metrics ?? {}), ...parsed.metrics },
    };
  });

  const summary =
    safeStatus
      .filter((s): s is TuyaCloudStatusItem => Boolean(s && typeof s === 'object' && typeof s.code === 'string'))
      .slice(0, 2)
      .map((s) => `${s.code}:${String(s.value)}`)
      .join(' · ') || (event.online === false ? 'offline' : 'online');

  const eventLog: MqttPacketLog = {
    id: `tuya-evt-${crypto.randomUUID()}`,
    coreId,
    topic: `tuya/cloud/${event.deviceId}`,
    deviceId: `${coreId}-tuya-${event.deviceId}`,
    summary,
    metrics: parsed.metrics,
    traceparent,
    timestamp: ts,
  };

  return {
    nextState: {
      ...state,
      devices,
      mqttEvents: [eventLog, ...state.mqttEvents].slice(0, 40),
    },
    eventLog,
  };
}

export function applyTuyaLocalDataToState(
  state: AppState,
  event: TuyaLocalDataEvent,
  meta?: {
    name?: string;
    roomId?: string;
    category?: DeviceCategory;
    ip?: string;
    version?: TuyaLocalVersion;
    canonicalDeviceId?: string;
    canonicalCoreId?: string;
    irProfile?: string;
    capabilities?: TuyaMappedCapability[];
    authoritativeIdentity?: boolean;
  },
  traceparent = createTraceparent()
): { nextState: AppState; eventLog: MqttPacketLog } {
  const safeDps =
    event.dps && typeof event.dps === 'object' && !Array.isArray(event.dps) ? event.dps : {};
  const parsed = extractMetricsFromLocalDps(safeDps);
  const ts = event.receivedAtIso || '';
  if (!event.coreId) {
    return {
      nextState: state,
      eventLog: {
        id: `tuya-loc-${crypto.randomUUID()}`,
        coreId: '',
        topic: `tuya/local/${event.deviceId}`,
        deviceId: `tuya-${event.deviceId}`,
        summary:
          Object.entries(safeDps)
            .slice(0, 2)
            .map(([k, v]) => `dp${k}:${String(v)}`)
            .join(' · ') || 'Local DPS',
        metrics: parsed.metrics,
        traceparent,
        timestamp: ts,
      },
    };
  }
  const coreId = event.coreId;
  if (coreId) {
    const localKey = deviceRemovalKey({ coreId, protocol: 'tuya_local', tuyaMode: 'local', tuyaDeviceId: event.deviceId });
    if ((state.removedDeviceKeys || []).includes(localKey)) {
      return { nextState: state, eventLog: { id: `tuya-loc-${crypto.randomUUID()}`, coreId, topic: `tuya/local/${event.deviceId}`, deviceId: `tuya-${event.deviceId}`, summary: 'Removed device ignored.', metrics: {}, traceparent, timestamp: ts } };
    }
  }
  const idx = state.devices.findIndex(
    (d) => d.coreId === coreId &&
      d.tuyaDeviceId === event.deviceId &&
      d.tuyaSource === 'local' &&
      d.tuyaMode === 'local' &&
      d.protocol === 'tuya_local'
  );
  if (idx >= 0) {
    const prevLastSeen = state.devices[idx]?.lastSeen;
    if (ts && prevLastSeen && ts < prevLastSeen) {
      return {
        nextState: state,
        eventLog: {
          id: `tuya-loc-${crypto.randomUUID()}`,
          coreId,
          topic: `tuya/local/${event.deviceId}`,
          deviceId: `tuya-${event.deviceId}`,
          summary: 'Stale Tuya Local observation ignored.',
          metrics: parsed.metrics,
          traceparent,
          timestamp: ts,
        },
      };
    }
  }
  const metaHasCanonical = meta?.canonicalDeviceId !== undefined || meta?.canonicalCoreId !== undefined;
  const metaHasProfile = meta?.irProfile !== undefined;
  const metaHasCapabilities = meta?.capabilities !== undefined;
  const authoritativeIdentity = meta?.authoritativeIdentity === true;
  const canonicalDeviceId = verifiedCanonicalId(meta?.canonicalDeviceId);
  const canonicalCoreId = meta?.canonicalCoreId ?? coreId;
  const irProfile = meta?.irProfile;
  const capableOf = (canonical: string | undefined, profile: string | undefined): boolean =>
    Boolean(canonical && canonical.startsWith('d_') && profile === 'wifi_system_dp201_202_v1');
  const irCapable = capableOf(canonicalDeviceId, irProfile);
  const devices = [...state.devices];

  if (idx === -1) {
    const baseId = `${coreId}-tuya-local-${event.deviceId}`;
    const hasIdConflict = devices.some((d) => d.id === baseId);
    devices.push({
      id: hasIdConflict ? `${baseId}-local` : baseId,
      name: meta?.name || `Tuya ${event.deviceId.slice(-4)}`,
      roomId: meta?.roomId || state.rooms[0]?.id || '',
      category: meta?.category || 'switches',
      protocol: 'tuya_local',
      isOn: parsed.isOn ?? false,
      isFavorite: true,
      online: Boolean(event.online),
      wattage: parsed.wattage ?? 0,
      signalStrength: -40,
      lastSeen: ts,
      tuyaDeviceId: event.deviceId,
      tuyaMode: 'local',
      tuyaSource: 'local',
      ...(canonicalDeviceId ? { tuyaCanonicalDeviceId: canonicalDeviceId } : {}),
      tuyaCanonicalCoreId: canonicalCoreId,
      ...(irProfile ? { tuyaIrProfile: irProfile } : {}),
      tuyaIrCapable: irCapable,
      tuyaCapabilities: canonicalDeviceId ? sanitizeCapabilities(meta?.capabilities) : [],
      capabilities: canonicalDeviceId ? sanitizeCapabilities(meta?.capabilities) : [],
      tuyaLocalIp: meta?.ip,
      tuyaLocalVersion: meta?.version ?? '3.3',
      tuyaLocalKeySet: true,
      coreId,
      coreManaged: true,
      traceparent,
      metrics: parsed.metrics,
    });
  } else {
    const prev = devices[idx];
    const identityAuthoritative = authoritativeIdentity || metaHasCanonical;
    const nextCanonical = identityAuthoritative ? canonicalDeviceId : prev.tuyaCanonicalDeviceId;
    const nextProfile = (authoritativeIdentity || metaHasProfile) ? irProfile : prev.tuyaIrProfile;
    const capabilitiesAuthoritative = identityAuthoritative || authoritativeIdentity || metaHasCapabilities;
    devices[idx] = {
      ...prev,
      protocol: 'tuya_local',
      tuyaMode: 'local',
      tuyaSource: 'local',
      ...(identityAuthoritative
        ? {
            ...(nextCanonical ? { tuyaCanonicalDeviceId: nextCanonical } : { tuyaCanonicalDeviceId: undefined }),
            tuyaCanonicalCoreId: canonicalCoreId,
          }
        : {}),
      ...((authoritativeIdentity || metaHasProfile)
        ? { tuyaIrProfile: irProfile }
        : {}),
      tuyaIrCapable: capableOf(nextCanonical, nextProfile),
      tuyaCapabilities: capabilitiesAuthoritative
        ? (verifiedCanonicalId(nextCanonical) ? sanitizeCapabilities(meta?.capabilities) : [])
        : prev.tuyaCapabilities,
      capabilities: capabilitiesAuthoritative
        ? (verifiedCanonicalId(nextCanonical) ? sanitizeCapabilities(meta?.capabilities) : [])
        : prev.capabilities,
      online: Boolean(event.online),
      isOn: parsed.isOn ?? prev.isOn,
      wattage: parsed.wattage ?? prev.wattage,
      tuyaLocalIp: meta?.ip ?? prev.tuyaLocalIp,
      tuyaLocalVersion: meta?.version ?? prev.tuyaLocalVersion,
      tuyaLocalKeySet: true,
      coreId,
      coreManaged: true,
      lastSeen: ts,
      traceparent,
      metrics: { ...(prev.metrics ?? {}), ...parsed.metrics },
    };
  }

  const summary =
    Object.entries(safeDps)
      .slice(0, 2)
      .map(([k, v]) => `dp${k}:${String(v)}`)
      .join(' · ') || 'Local DPS';

  const eventLog: MqttPacketLog = {
    id: `tuya-loc-${crypto.randomUUID()}`,
    coreId,
    topic: `tuya/local/${event.deviceId}`,
    deviceId: `tuya-${event.deviceId}`,
    summary,
    metrics: parsed.metrics,
    traceparent,
    timestamp: ts,
  };

  return {
    nextState: {
      ...state,
      devices,
      mqttEvents: [eventLog, ...state.mqttEvents].slice(0, 40),
    },
    eventLog,
  };
}

export function applyCoreZigbeeDataToState(
  state: AppState,
  event: CoreZigbeeDeviceEvent,
  traceparent = createTraceparent()
): { nextState: AppState; eventLog: MqttPacketLog } {
  const safeMetrics: Record<string, number | boolean | string> = {};
  const rawMetrics =
    event.metrics && typeof event.metrics === 'object' && !Array.isArray(event.metrics)
      ? event.metrics
      : {};
  for (const [k, v] of Object.entries(rawMetrics)) {
    if (typeof v === 'number' || typeof v === 'boolean' || typeof v === 'string') {
      safeMetrics[k] = v;
    }
  }

  const ts = event.receivedAtIso || nowIso();
  const coreId = event.coreId || state.activeCoreId || 'core-primary';
  const zigbeeKey = deviceRemovalKey({ coreId, protocol: 'zigbee2mqtt', ieeeAddress: event.ieeeAddress });
  if ((state.removedDeviceKeys || []).includes(zigbeeKey)) {
    const eventLog: MqttPacketLog = {
      id: `zigbee-${crypto.randomUUID()}`,
      coreId,
      topic: `zigbee/${event.ieeeAddress}`,
      deviceId: `core-zb-${event.ieeeAddress}`,
      summary: 'Removed device ignored.',
      metrics: {},
      traceparent,
      timestamp: ts,
    };
    return { nextState: state, eventLog };
  }
  const id = `core-zb-${event.ieeeAddress}`;
  const idx = state.devices.findIndex(
    (d) =>
      (d.coreId === coreId || !d.coreId) &&
      (d.id === id || (d.ieeeAddress && d.ieeeAddress === event.ieeeAddress))
  );
  if (idx >= 0) {
    const prevLastSeen = state.devices[idx]?.lastSeen;
    if (ts && prevLastSeen && ts < prevLastSeen) {
      return {
        nextState: state,
        eventLog: {
          id: `zigbee-${crypto.randomUUID()}`,
          coreId,
          topic: `zigbee/${event.ieeeAddress}`,
          deviceId: id,
          summary: 'Stale Zigbee observation ignored.',
          metrics: safeMetrics,
          traceparent,
          timestamp: ts,
        },
      };
    }
  }
  const devices = [...state.devices];

  const isOnVal =
    typeof safeMetrics.state === 'string'
      ? safeMetrics.state.toUpperCase() === 'ON'
      : typeof safeMetrics.state === 'boolean'
      ? safeMetrics.state
      : undefined;

  const wattage =
    typeof safeMetrics.power === 'number'
      ? round(safeMetrics.power, 1)
      : typeof safeMetrics.watt === 'number'
      ? round(safeMetrics.watt, 1)
      : undefined;

  const category: DeviceCategory =
    typeof safeMetrics.temperature === 'number' || typeof safeMetrics.co2 === 'number'
      ? 'sensors'
      : typeof safeMetrics.brightness === 'number'
      ? 'lighting'
      : 'switches';

  if (idx === -1) {
    devices.push({
      id,
      name: event.friendlyName || `Zigbee ${event.ieeeAddress.slice(-4)}`,
      roomId: state.rooms[0]?.id ?? '',
      category,
      protocol: 'zigbee2mqtt',
      isOn: isOnVal ?? false,
      isFavorite: true,
      online: Boolean(event.online),
      wattage: wattage ?? 0,
      signalStrength:
        typeof safeMetrics.linkquality === 'number' ? -Math.max(30, 100 - Math.round(safeMetrics.linkquality / 3)) : -55,
      lastSeen: ts,
      ieeeAddress: event.ieeeAddress,
      mqttTopic: `core/zigbee/${event.friendlyName || event.ieeeAddress}`,
      commandTopic: `zigbee2mqtt/${event.friendlyName || event.ieeeAddress}/set`,
      coreId,
      coreManaged: true,
      traceparent,
      metrics: safeMetrics,
    });
  } else {
    const prev = devices[idx];
    devices[idx] = {
      ...prev,
      name: prev.name || event.friendlyName,
      protocol: 'zigbee2mqtt',
      online: Boolean(event.online),
      isOn: isOnVal ?? prev.isOn,
      wattage: wattage ?? prev.wattage,
      ieeeAddress: event.ieeeAddress,
      commandTopic: prev.commandTopic || `zigbee2mqtt/${event.friendlyName || event.ieeeAddress}/set`,
      coreId,
      coreManaged: true,
      lastSeen: ts,
      traceparent,
      metrics: { ...(prev.metrics ?? {}), ...safeMetrics },
    };
  }

  const summary =
    Object.entries(safeMetrics)
      .slice(0, 2)
      .map(([k, v]) => `${k}:${String(v)}`)
      .join(' · ') || 'Zigbee Core';

  const eventLog: MqttPacketLog = {
    id: `core-zb-evt-${crypto.randomUUID()}`,
    coreId,
    topic: `core/zigbee/${event.friendlyName || event.ieeeAddress}`,
    deviceId: id,
    summary,
    metrics: safeMetrics,
    traceparent,
    timestamp: ts,
  };

  return {
    nextState: {
      ...state,
      devices,
      mqttEvents: [eventLog, ...state.mqttEvents].slice(0, 40),
    },
    eventLog,
  };
}

export function applyCoreSnapshotToState(
  state: AppState,
  snapshot: CoreStateSnapshot | null | undefined,
  traceparent = createTraceparent(),
  coreId = state.activeCoreId || 'core-primary'
): AppState {
  if (!snapshot || typeof snapshot !== 'object') {
    return state;
  }

  let next = state;

  if (Array.isArray(snapshot.mqttPackets)) {
    for (const pkt of snapshot.mqttPackets) {
      if (!pkt || typeof pkt.topic !== 'string' || typeof pkt.payloadText !== 'string') continue;
      const res = ingestMqttPacketIntoState(next, { ...pkt, coreId });
      if (res) next = res.nextState;
    }
  }

  if (Array.isArray(snapshot.tuyaCloudDevices) && snapshot.tuyaCloudDevices.length > 0) {
    next = upsertTuyaCloudDevices(
      next,
      snapshot.tuyaCloudDevices,
      () => false,
      traceparent,
      coreId
    );
  }

  for (const tuya of Array.isArray(snapshot.tuyaDevices) ? snapshot.tuyaDevices : []) {
    if (!tuya || typeof tuya !== 'object' || !tuya.deviceId) continue;
    const existing = next.devices.find((d) =>
      d.coreId === coreId &&
      d.tuyaDeviceId === tuya.deviceId &&
      d.tuyaSource === 'local' &&
      d.tuyaMode === 'local' &&
      d.protocol === 'tuya_local'
    );
    const observedAt = (typeof tuya.lastSuccessAt === 'string' && tuya.lastSuccessAt) || existing?.lastSeen || '';
    const applied = applyTuyaLocalDataToState(
      next,
      {
        coreId,
        deviceId: tuya.deviceId,
        dps: tuya.dps && typeof tuya.dps === 'object' && !Array.isArray(tuya.dps) ? tuya.dps : {},
        online: Boolean(tuya.online),
        receivedAtIso: observedAt,
      },
      {
        name: tuya.name,
        ip: tuya.ip,
        version: tuya.version,
        canonicalDeviceId: tuya.canonicalDeviceId ?? undefined,
        canonicalCoreId: coreId,
        irProfile: tuya.irProfile ?? undefined,
        capabilities: Array.isArray(tuya.capabilities) ? tuya.capabilities : [],
        authoritativeIdentity: true,
      },
      traceparent
    );
    next = applied.nextState;
  }

  for (const zb of Array.isArray(snapshot.zigbeeDevices) ? snapshot.zigbeeDevices : []) {
    if (!zb || typeof zb !== 'object' || !zb.ieeeAddress) continue;
    next = applyCoreZigbeeDataToState(next, { ...zb, coreId }, traceparent).nextState;
  }

  const incomingLogs = (Array.isArray(snapshot.logs) ? snapshot.logs : [])
    .filter((l): l is CoreStateSnapshot['logs'][number] => Boolean(l && typeof l === 'object'))
    .map((l) => ({ ...l, coreId }));
  const otherCoreLogs = next.coreLogs.filter((l) => l.coreId && l.coreId !== coreId);
  const mergedLogs = [...incomingLogs, ...otherCoreLogs]
    .sort((a, b) => b.timestamp.localeCompare(a.timestamp))
    .slice(0, 160);

  return {
    ...next,
    mqttStatus:
      coreId === next.activeCoreId && snapshot.mqttStatus
        ? {
            ...snapshot.mqttStatus,
            topicsSeen: Array.isArray(snapshot.mqttStatus.topicsSeen)
              ? snapshot.mqttStatus.topicsSeen
              : [],
          }
        : next.mqttStatus,
    tuyaStatus:
      coreId === next.activeCoreId
        ? {
            ...next.tuyaStatus,
            ...(snapshot.tuyaCloudStatus ?? {}),
            localDevicesOnline: snapshot.tuyaLocalOnline ?? next.tuyaStatus.localDevicesOnline,
            discoveredLan: Array.isArray(snapshot.discoveredLan)
              ? snapshot.discoveredLan
              : next.tuyaStatus.discoveredLan,
          }
        : next.tuyaStatus,
    zigbee:
      coreId === next.activeCoreId
        ? {
            ...next.zigbee,
            connected: snapshot.zigbeeOnline || next.zigbee.connected,
            permitJoinSeconds: snapshot.zigbeePermitJoinSeconds ?? 0,
          }
        : next.zigbee,
    coreLogs: mergedLogs,
  };
}
