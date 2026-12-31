import { AppError, validationError } from '../../domain/errors.ts';
import { nowIso, deviceSupportsPower, deviceSupportsLevel, deviceRemovalKey } from '@ruangkit/contracts';
import type { IRuangKitCoreClient } from '../../domain/ports.ts';
import {
  applyTuyaCommandSubmission,
  isTuyaControlDevice,
  resolveTuyaControlCapability,
  sendTuyaLevelControl,
  type TuyaControlOutcome,
} from '../../domain/tuyaCanonicalControl.ts';
import type { ActivityLog, AppState, Device, DeviceCategory } from '@ruangkit/contracts';

interface DeviceIoContext {
  requireCoreClient(userId: string, coreId: string): IRuangKitCoreClient;
  dispatchDeviceSwitch(core: IRuangKitCoreClient, device: Device, nextOn: boolean, traceparent: string): Promise<TuyaControlOutcome | null>;
  applyDevicePower(state: AppState, device: Device, isOn: boolean, source: string, traceparent: string): AppState;
}

export async function toggleWorkspaceDevice(
  state: AppState,
  userId: string,
  deviceId: string,
  source: string,
  traceparent: string,
  context: DeviceIoContext,
): Promise<AppState> {
  const device = state.devices.find((item) => item.id === deviceId);
  if (!device) throw new AppError(404, 'Not Found', 'Device not found.', 'device-not-found');
  const core = context.requireCoreClient(userId, device.coreId || state.activeCoreId);
  if (!isTuyaControlDevice(device) && !deviceSupportsPower(device)) {
    throw validationError('This device does not support remote switching.', { deviceId: 'Device has no writable power capability.' });
  }
  const powerDispatchable = isTuyaControlDevice(device)
    ? resolveTuyaControlCapability(device, 'switch') !== null
    : (device.protocol === 'zigbee2mqtt' ? Boolean(device.ieeeAddress || device.name || device.commandTopic) : Boolean(device.commandTopic));
  if (!powerDispatchable) {
    if (isTuyaControlDevice(device)) {
      throw new AppError(409, 'Conflict', 'Tuya control requires a verified writable capability from Core.', 'tuya-control-unmapped');
    }
    throw validationError('This device does not support remote switching.', { deviceId: 'Device has no command path.' });
  }
  const nextOn = !device.isOn;
  const outcome = await context.dispatchDeviceSwitch(core, device, nextOn, traceparent);
  if (outcome) {
    return applyTuyaCommandSubmission(state, device.id, 'switch', nextOn, outcome);
  }
  return context.applyDevicePower(state, device, nextOn, source, traceparent);
}

export async function setWorkspaceDeviceLevel(
  state: AppState,
  userId: string,
  deviceId: string,
  rawLevel: unknown,
  traceparent: string,
  context: DeviceIoContext,
): Promise<AppState> {
  const level = Number(rawLevel);
  if (!Number.isFinite(level) || level < 0 || level > 100) {
    throw validationError('Level must be 0..100.', { level: 'Level must be between 0 and 100.' });
  }
  const device = state.devices.find((item) => item.id === deviceId);
  if (!device) throw new AppError(404, 'Not Found', 'Device not found.', 'device-not-found');
  const core = context.requireCoreClient(userId, device.coreId || state.activeCoreId);
  if (!isTuyaControlDevice(device) && !deviceSupportsLevel(device)) {
    throw validationError('This device does not support level control.', { level: 'Device has no writable level capability.' });
  }
  const levelDispatchable = isTuyaControlDevice(device)
    ? resolveTuyaControlCapability(device, 'level') !== null
    : (device.protocol === 'zigbee2mqtt' ? Boolean(device.ieeeAddress || device.name || device.commandTopic) : Boolean(device.commandTopic));
  if (!levelDispatchable) {
    if (isTuyaControlDevice(device)) {
      throw new AppError(409, 'Conflict', 'Tuya control requires a verified writable capability from Core.', 'tuya-control-unmapped');
    }
    throw validationError('This device does not support level control.', { level: 'Device has no command path.' });
  }
  if (isTuyaControlDevice(device)) {
    const outcome = await sendTuyaLevelControl(core, device, level, traceparent);
    return applyTuyaCommandSubmission(state, device.id, 'level', level, outcome);
  }
  if (device.protocol === 'zigbee2mqtt') {
    await core.sendZigbeeCommand(device.ieeeAddress || device.name, { brightness: Math.round((level / 100) * 254) }, traceparent);
  } else if (device.commandTopic) {
    await core.publishMqtt(device.commandTopic, { [device.commandKey || 'level']: level }, traceparent);
  }
  return state;
}

export async function provisionWorkspaceDevice(
  state: AppState,
  userId: string,
  coreId: string,
  data: Record<string, unknown>,
  traceparent: string,
  requireCoreClient: (userId: string, coreId: string) => IRuangKitCoreClient,
  getRoomName: (state: AppState, roomId: string) => string,
  makeLog: (params: Omit<ActivityLog, 'id' | 'timestamp'>) => ActivityLog,
): Promise<AppState> {
  const name = String(data.name ?? '').trim();
  if (!name || name.length < 2) throw validationError('Device name min 2 characters.', { name: 'Device name min 2 characters.' });
  const core = requireCoreClient(userId, coreId);
  const roomId = String(data.roomId ?? state.rooms[0]?.id ?? '');
  const category = (data.category as DeviceCategory) || 'switches';
  const protocol = (data.protocol as Device['protocol']) || 'mqtt';
  const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, '-');
  const topicPrefix = core.getCoreKey() || core.id;
  const mqttTopic = typeof data.mqttTopic === 'string' && data.mqttTopic.trim() ? data.mqttTopic.trim() : `${topicPrefix}/${slug}/data`;
  const commandTopic = typeof data.commandTopic === 'string' && data.commandTopic.trim() ? data.commandTopic.trim() : `${topicPrefix}/${slug}/set`;
  const configuredWattage = Number(data.wattage);
  const device: Device = {
    id: `dev-${coreId}-${crypto.randomUUID()}`, name, roomId, category, protocol,
    isOn: false, isFavorite: Boolean(data.addAsFavorite ?? true), online: false,
    wattage: Number.isFinite(configuredWattage) && configuredWattage > 0 ? configuredWattage : 0,
    signalStrength: 0, lastSeen: '',
    mqttTopic, commandTopic, coreId: core.id, coreManaged: true, traceparent,
  };
  const deviceKey = deviceRemovalKey({ coreId: core.id, protocol, mqttTopic, commandTopic });
  const removedKeys = new Set(state.removedDeviceKeys || []);
  if (removedKeys.has(deviceKey) && data.forceReimport !== true) {
    throw validationError('Device was previously removed. Use explicit reimport to add it again.', { deviceId: 'Previously removed device.' });
  }
  const existingIdx = state.devices.findIndex((item) =>
    item.coreId === core.id &&
    item.protocol === protocol &&
    (item.mqttTopic || '') === mqttTopic &&
    (item.commandTopic || '') === commandTopic
  );
  const devices = [...state.devices];
  if (existingIdx >= 0) {
    const existing = devices[existingIdx]!;
    devices[existingIdx] = {
      ...existing,
      // Preserve user-facing metadata on repeated import/sync.
      name: existing.name,
      roomId: existing.roomId,
      isFavorite: existing.isFavorite,
      protocol,
      mqttTopic,
      commandTopic,
      coreManaged: true,
      traceparent,
    };
  } else {
    devices.push(device);
  }
  const nextRemovedKeys = data.forceReimport === true
    ? (state.removedDeviceKeys || []).filter((key) => key !== deviceKey)
    : state.removedDeviceKeys;
  return { ...state, devices, removedDeviceKeys: nextRemovedKeys, activityLogs: [makeLog({
    deviceOrPlace: name, roomName: getRoomName(state, roomId), source: core.getName(), sourceDetail: mqttTopic,
    statusLabel: 'Added', badgeTone: 'blue', traceparent,
  }), ...state.activityLogs] };
}

export async function publishWorkspaceMqtt(
  state: AppState,
  userId: string,
  coreId: string,
  data: Record<string, unknown>,
  traceparent: string,
  requireCoreClient: (userId: string, coreId: string) => IRuangKitCoreClient,
  makeLog: (params: Omit<ActivityLog, 'id' | 'timestamp'>) => ActivityLog,
): Promise<AppState> {
  const topic = String(data.topic ?? '').trim();
  const payload = data.payload;
  if (!topic) throw validationError('MQTT topic required.', { topic: 'MQTT topic required.' });
  if (topic.length === 0 || /[+#\u0000]/.test(topic) || topic === '$SYS' || topic.startsWith('$SYS/') || topic === 'ruangkit/v1/cores' || topic.startsWith('ruangkit/v1/cores/')) {
    throw validationError('MQTT topic is reserved or contains forbidden characters.', { topic: 'Use a publish topic without wildcards, null bytes, or reserved prefixes.' });
  }
  let parsed: Record<string, unknown>;
  if (typeof payload === 'string') {
    try {
      const candidate: unknown = JSON.parse(payload);
      if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate)) throw new Error('not-object');
      parsed = candidate as Record<string, unknown>;
    } catch {
      throw validationError('Payload must be valid JSON object.', { payload: 'Payload must be valid JSON object.' });
    }
  } else if (payload && typeof payload === 'object' && !Array.isArray(payload)) parsed = payload as Record<string, unknown>;
  else throw validationError('Payload must be valid JSON object.', { payload: 'Payload must be valid JSON object.' });
  const core = requireCoreClient(userId, coreId);
  await core.publishMqtt(topic, parsed, traceparent);
  return { ...state, activityLogs: [makeLog({
    deviceOrPlace: topic, roomName: core.getName(), source: 'MQTT Publish', sourceDetail: JSON.stringify(parsed).slice(0, 60),
    statusLabel: 'Sent', badgeTone: 'green', traceparent,
  }), ...state.activityLogs] };
}

export async function setWorkspaceMcuPin(
  state: AppState,
  userId: string,
  mcuId: string,
  pinName: string,
  value: number | boolean | string,
  traceparent: string,
  requireCoreClient: (userId: string, coreId: string) => IRuangKitCoreClient,
  getRoomName: (state: AppState, roomId: string) => string,
  makeLog: (params: Omit<ActivityLog, 'id' | 'timestamp'>) => ActivityLog,
): Promise<AppState> {
  const mcu = state.microcontrollers.find((item) => item.id === mcuId);
  const pin = mcu?.pins.find((item) => item.pin === pinName);
  if (!mcu || !pin) throw new AppError(404, 'Not Found', 'Node or pin not found.', 'pin-not-found');
  const core = requireCoreClient(userId, mcu.coreId || state.activeCoreId);
  const targetTopic = pin.commandTopic || mcu.commandTopic;
  if (targetTopic) await core.publishMqtt(targetTopic, { [pin.commandKey || pin.pin]: value }, traceparent);
  const timestamp = nowIso();
  return {
    ...state,
    microcontrollers: state.microcontrollers.map((item) => item.id !== mcuId ? item : {
      ...item, pins: item.pins.map((entry) => entry.pin === pinName ? { ...entry, value, lastUpdated: timestamp } : entry),
    }),
    devices: state.devices.map((device) => device.mcuId === mcuId && device.virtualPin === pinName ? {
      ...device, isOn: typeof value === 'boolean' ? value : device.isOn, lastSeen: timestamp, traceparent,
    } : device),
    activityLogs: [makeLog({
      deviceOrPlace: `${mcu.name} · ${pin.pin}`, roomName: getRoomName(state, mcu.roomId),
      source: core.getName(), sourceDetail: targetTopic || mcu.mqttTopic || 'Pin', statusLabel: String(value),
      badgeTone: 'blue', traceparent,
    }), ...state.activityLogs],
  };
}

export async function toggleWorkspaceDeviceGroup(
  state: AppState,
  userId: string,
  groupId: string,
  traceparent: string,
  context: DeviceIoContext,
): Promise<AppState> {
  const group = state.deviceGroups.find((item) => item.id === groupId);
  if (!group) return state;
  const members = group.deviceIds
    .map((id) => state.devices.find((device) => device.id === id))
    .filter((device): device is NonNullable<typeof device> => Boolean(device));
  const targetOn = !members.some((device) => device.isOn);
  for (const device of members) {
    if (!deviceSupportsPower(device)) continue;
    const powerDispatchable = isTuyaControlDevice(device)
      ? resolveTuyaControlCapability(device, 'switch') !== null
      : (device.protocol === 'zigbee2mqtt' ? Boolean(device.ieeeAddress || device.name || device.commandTopic) : Boolean(device.commandTopic));
    if (!powerDispatchable) continue;
    const core = context.requireCoreClient(userId, device.coreId || state.activeCoreId);
    try {
      const outcome = await context.dispatchDeviceSwitch(core, device, targetOn, traceparent);
      state = outcome
        ? applyTuyaCommandSubmission(state, device.id, 'switch', targetOn, outcome)
        : context.applyDevicePower(state, device, targetOn, 'Group', traceparent);
    } catch {
      // Preserve partial failure honestly; continue with remaining eligible members.
    }
  }
  return state;
}
