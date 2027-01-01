import { createTraceparent, isDeviceRemoved, nowIso } from '@ruangkit/contracts';
import type { AppState, DeviceCategory, MqttPacketLog, TuyaMappedCapability } from '@ruangkit/contracts';
import type { CoreZigbeeDeviceEvent } from '../../domain/ports.ts';

function round(val: number, decimals = 2): number {
  const factor = 10 ** decimals;
  return Math.round(val * factor) / factor;
}

/** Preserves only verified Core catalog fields; never derives capability from metrics. */
function sanitizeCapabilities(input: TuyaMappedCapability[] | undefined): TuyaMappedCapability[] {
  if (!Array.isArray(input)) return [];
  const out: TuyaMappedCapability[] = [];
  for (const raw of input) {
    if (!raw || typeof raw !== 'object' || typeof raw.id !== 'string' || !raw.id.trim()) continue;
    if (typeof raw.access !== 'string' || typeof raw.valueType !== 'string') continue;
    const cap: TuyaMappedCapability = {
      id: raw.id.trim(), access: raw.access, valueType: raw.valueType,
    };
    if (typeof raw.endpoint === 'string') cap.endpoint = raw.endpoint;
    if (typeof raw.kind === 'string') cap.kind = raw.kind;
    if (typeof raw.deviceClass === 'string') cap.deviceClass = raw.deviceClass;
    if (typeof raw.unit === 'string') cap.unit = raw.unit;
    if (typeof raw.min === 'number' && Number.isFinite(raw.min)) cap.min = raw.min;
    if (typeof raw.max === 'number' && Number.isFinite(raw.max)) cap.max = raw.max;
    if (typeof raw.step === 'number' && Number.isFinite(raw.step)) cap.step = raw.step;
    if (Array.isArray(raw.enum)) {
      cap.enum = raw.enum.filter((v): v is string | number | boolean =>
        typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean'
      );
    }
    if (raw.mapping && typeof raw.mapping === 'object' && !Array.isArray(raw.mapping)) {
      cap.mapping = raw.mapping as Record<string, unknown>;
    }
    out.push(cap);
  }
  return out;
}

function signalFromLinkquality(linkquality: number): number {
  return -Math.max(30, 100 - Math.round(linkquality / 3));
}

/**
 * Applies an authoritative Core Zigbee observation. New bindings receive a Core-scoped
 * workspace ID so identical IEEE addresses on different Cores never collide.
 * Legacy unbound records keep their existing ID on first deterministic adoption.
 */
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
  const ieee = event.ieeeAddress;
  const scopedId = `core-zb-${coreId}-${ieee}`;
  const legacyId = `core-zb-${ieee}`;
  if (isDeviceRemoved(state.removedDeviceKeys, { coreId, protocol: 'zigbee2mqtt', ieeeAddress: ieee })) {
    const eventLog: MqttPacketLog = {
      id: `zigbee-${crypto.randomUUID()}`,
      coreId,
      topic: `zigbee/${ieee}`,
      deviceId: scopedId,
      summary: 'Removed device ignored.',
      metrics: {},
      traceparent,
      timestamp: ts,
    };
    return { nextState: state, eventLog };
  }

  const idx = state.devices.findIndex((d) =>
    d.coreId === coreId &&
    (d.id === scopedId || d.id === legacyId || (d.ieeeAddress && d.ieeeAddress === ieee))
  );
  const legacyIdx = idx === -1
    ? state.devices.findIndex(
        (d) =>
          !d.coreId &&
          (d.id === legacyId || (d.ieeeAddress && d.ieeeAddress === ieee)) &&
          !state.devices.some((other) => other.coreId && other.ieeeAddress === ieee)
      )
    : -1;
  const targetIdx = idx >= 0 ? idx : legacyIdx;
  const prev = targetIdx >= 0 ? state.devices[targetIdx]! : undefined;
  if (prev && prev.lastSeen && ts && ts < prev.lastSeen) {
    return {
      nextState: state,
      eventLog: {
        id: `zigbee-${crypto.randomUUID()}`,
        coreId,
        topic: `zigbee/${ieee}`,
        deviceId: prev.id,
        summary: 'Stale Zigbee observation ignored.',
        metrics: safeMetrics,
        traceparent,
        timestamp: ts,
      },
    };
  }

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

  const signalStrength =
    typeof safeMetrics.linkquality === 'number' ? signalFromLinkquality(safeMetrics.linkquality) : undefined;

  const category: DeviceCategory =
    typeof safeMetrics.temperature === 'number' || typeof safeMetrics.co2 === 'number'
      ? 'sensors'
      : typeof safeMetrics.brightness === 'number'
        ? 'lighting'
        : 'switches';

  const devices = [...state.devices];
  const capabilities = event.capabilities === undefined ? undefined : sanitizeCapabilities(event.capabilities);
  if (targetIdx === -1) {
    devices.push({
      id: scopedId,
      ...(capabilities ? { capabilities } : {}),
      name: event.friendlyName || `Zigbee ${ieee.slice(-4)}`,
      roomId: state.rooms[0]?.id ?? '',
      category,
      protocol: 'zigbee2mqtt',
      isOn: isOnVal ?? false,
      isFavorite: true,
      online: Boolean(event.online),
      wattage,
      signalStrength,
      lastSeen: ts,
      ieeeAddress: ieee,
      mqttTopic: `core/zigbee/${event.friendlyName || ieee}`,
      commandTopic: `zigbee2mqtt/${event.friendlyName || ieee}/set`,
      coreId,
      coreManaged: true,
      traceparent,
      metrics: safeMetrics,
    });
  } else if (prev) {
    devices[targetIdx] = {
      ...prev,
      // Preserve user rename across telemetry; name-derived commandTopic is not authorization.
      name: prev.name || event.friendlyName || `Zigbee ${ieee.slice(-4)}`,
      ...(capabilities ? { capabilities } : {}),
      protocol: 'zigbee2mqtt',
      online: Boolean(event.online),
      isOn: isOnVal ?? prev.isOn,
      wattage: wattage ?? prev.wattage,
      signalStrength: signalStrength ?? prev.signalStrength,
      ieeeAddress: ieee,
      commandTopic: prev.commandTopic || `zigbee2mqtt/${event.friendlyName || ieee}/set`,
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
    topic: `core/zigbee/${event.friendlyName || ieee}`,
    deviceId: prev?.id ?? scopedId,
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
