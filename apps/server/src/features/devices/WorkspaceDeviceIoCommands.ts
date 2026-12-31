import { AppError, validationError } from '../../domain/errors.ts';
import {
  DEVICE_CATEGORIES,
  INTEGRATION_PROTOCOLS,
  deviceRemovalKey,
  findMatchingRemovedKey,
  nowIso,
  type CommandFeedbackSummary,
  type DeviceCommandMapping,
  type TuyaMappedCapability,
} from '@ruangkit/contracts';
import type { IRuangKitCoreClient } from '../../domain/ports.ts';
import {
  applyTuyaCommandSubmission,
  sendTuyaLevelControl,
  type TuyaControlOutcome,
} from '../../domain/tuyaCanonicalControl.ts';
import { applyCommandFeedback } from '../../domain/commandFeedback.ts';
import { sanitizeMappedCapabilities } from '../../domain/capabilities.ts';
import {
  publishPowerCommand,
  requireCommandCore,
  resolveLevelCommand,
  resolvePowerCommand,
  validateLevelPercent,
} from '../../domain/deviceCommandValidation.ts';
import type { ActivityLog, AppState, Device, DeviceCategory } from '@ruangkit/contracts';

interface DeviceIoContext {
  requireCoreClient(userId: string, coreId: string): IRuangKitCoreClient;
  dispatchDeviceSwitch(core: IRuangKitCoreClient, device: Device, nextOn: boolean, traceparent: string): Promise<TuyaControlOutcome | null>;
  applyDevicePower(state: AppState, device: Device, isOn: boolean, source: string, traceparent: string): AppState;
}

function submittedFeedback(
  action: CommandFeedbackSummary['action'],
  traceparent: string,
  detail?: string
): CommandFeedbackSummary {
  return {
    action,
    submitted: 1,
    skipped: 0,
    failed: 0,
    traceparent,
    ...(detail ? { details: [detail] } : {}),
  };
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
  const command = resolvePowerCommand(device);
  const core = context.requireCoreClient(userId, device.coreId || state.activeCoreId);
  requireCommandCore(device, core);
  const nextOn = !device.isOn;
  if (command.kind === 'tuya') {
    const outcome = await context.dispatchDeviceSwitch(core, device, nextOn, traceparent);
    return applyCommandFeedback(
      applyTuyaCommandSubmission(state, device.id, 'switch', nextOn, outcome),
      submittedFeedback('device:toggle', traceparent, device.name),
      device.name
    );
  }
  await publishPowerCommand(core, command, nextOn, traceparent);
  return applyCommandFeedback(
    context.applyDevicePower(state, device, nextOn, source, traceparent),
    submittedFeedback('device:toggle', traceparent, device.name),
    device.name
  );
}

export async function setWorkspaceDeviceLevel(
  state: AppState,
  userId: string,
  deviceId: string,
  rawLevel: unknown,
  traceparent: string,
  context: DeviceIoContext,
): Promise<AppState> {
  const device = state.devices.find((item) => item.id === deviceId);
  if (!device) throw new AppError(404, 'Not Found', 'Device not found.', 'device-not-found');
  const command = resolveLevelCommand(device, rawLevel);
  const core = context.requireCoreClient(userId, device.coreId || state.activeCoreId);
  requireCommandCore(device, core);
  if (command.kind === 'tuya') {
    const outcome = await sendTuyaLevelControl(core, device, command.value, traceparent);
    return applyCommandFeedback(
      applyTuyaCommandSubmission(state, device.id, 'level', validateLevelPercent(rawLevel), outcome),
      submittedFeedback('device:level', traceparent, device.name),
      device.name
    );
  }
  if (command.kind === 'zigbee') {
    await core.sendZigbeeCommand(command.target, command.payload, traceparent);
  } else {
    await core.publishMqtt(command.topic, command.payload, traceparent);
  }
  return applyCommandFeedback(state, submittedFeedback('device:level', traceparent, device.name), device.name);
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
  if (coreId && core.id !== coreId) {
    throw new AppError(409, 'Conflict', 'Requested Core does not own this device.', 'core-mismatch');
  }
  const roomId = String(data.roomId ?? state.rooms[0]?.id ?? '');
  if (roomId && roomId !== 'all' && state.rooms.length > 0 && !state.rooms.some((room) => room.id === roomId)) {
    throw validationError('Invalid room.', { roomId: 'Select a valid room.' });
  }
  const category = (data.category as DeviceCategory) || 'switches';
  if (!DEVICE_CATEGORIES.includes(category)) throw validationError('Invalid device category.', { category: 'Select a valid category.' });
  const protocol = (data.protocol as Device['protocol']) || 'mqtt';
  if (!INTEGRATION_PROTOCOLS.includes(protocol)) throw validationError('Invalid protocol.', { protocol: 'Select a valid protocol.' });
  // Manual provisioning only supports explicit MQTT bindings; Tuya/Zigbee identities come from Core discovery.
  if (protocol !== 'mqtt') {
    throw validationError('Unsupported provisioning route.', { protocol: 'Use Core discovery for Tuya or Zigbee devices.' });
  }
  const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, '-');
  const topicPrefix = core.getCoreKey() || core.id;
  const explicitMqttTopic = typeof data.mqttTopic === 'string' && data.mqttTopic.trim() ? data.mqttTopic.trim() : '';
  const explicitCommandTopic = typeof data.commandTopic === 'string' && data.commandTopic.trim() ? data.commandTopic.trim() : '';
  const mqttTopic = explicitMqttTopic || `${topicPrefix}/${slug}/data`;
  // commandTopic: null explicitly records a telemetry-only binding with no command topic.
  const commandTopic = data.commandTopic === null ? '' : (explicitCommandTopic || `${topicPrefix}/${slug}/set`);
  const invalidTopic = (topic: string): boolean => /[+#\u0000]/.test(topic) || topic.startsWith('$SYS') || topic.startsWith('ruangkit/v1/cores');
  if (invalidTopic(mqttTopic) || invalidTopic(commandTopic)) {
    throw validationError('Invalid MQTT topic.', { mqttTopic: 'Topic contains wildcards, null bytes, or reserved prefixes.' });
  }
  const rawMapping = data.commandMapping && typeof data.commandMapping === 'object' && !Array.isArray(data.commandMapping)
    ? data.commandMapping as Record<string, unknown> : {};
  const commandMapping: DeviceCommandMapping = {};
  if (typeof rawMapping.power === 'string' && rawMapping.power.trim()) commandMapping.power = rawMapping.power.trim();
  if (typeof rawMapping.level === 'string' && rawMapping.level.trim()) commandMapping.level = rawMapping.level.trim();
  if (typeof rawMapping.levelScale === 'number' && Number.isFinite(rawMapping.levelScale) && rawMapping.levelScale > 0) {
    commandMapping.levelScale = rawMapping.levelScale;
  }
  if (typeof rawMapping.min === 'number' && Number.isFinite(rawMapping.min)) commandMapping.min = rawMapping.min;
  if (typeof rawMapping.max === 'number' && Number.isFinite(rawMapping.max)) commandMapping.max = rawMapping.max;
  if (typeof rawMapping.step === 'number' && Number.isFinite(rawMapping.step) && rawMapping.step > 0) commandMapping.step = rawMapping.step;
  // Only an explicitly selected power contract creates the legacy 'state' mapping;
  // never infer power from a topic or override explicit level-only/read-only intent.
  if (data.powerContract === 'state' && commandMapping.power === undefined) {
    commandMapping.power = 'state';
  }
  const legacyCommandKey = typeof data.commandKey === 'string' && data.commandKey.trim()
    ? data.commandKey.trim() : undefined;
  const capabilities = Array.isArray(data.capabilities) ? sanitizeMappedCapabilities(data.capabilities) : undefined;
  const configuredWattage = Number(data.wattage);
  const device: Device = {
    id: `dev-${core.id}-${crypto.randomUUID()}`, name, roomId, category, protocol,
    isOn: false, isFavorite: Boolean(data.addAsFavorite ?? true), online: false,
    configuredWattage: Number.isFinite(configuredWattage) && configuredWattage > 0 ? configuredWattage : undefined,
    signalStrength: undefined, lastSeen: '',
    mqttTopic, ...(commandTopic ? { commandTopic } : {}),
    ...(legacyCommandKey ? { commandKey: legacyCommandKey } : {}),
    ...(Object.keys(commandMapping).length > 0 ? { commandMapping } : {}),
    ...(capabilities ? { capabilities } : {}),
    coreId: core.id, coreManaged: true, traceparent,
  };
  const deviceKey = deviceRemovalKey(device);
  const matchingTombstone = findMatchingRemovedKey(state.removedDeviceKeys, deviceKey);
  if (matchingTombstone && data.forceReimport !== true) {
    throw validationError('Device was previously removed. Use explicit reimport to add it again.', { deviceId: 'Previously removed device.' });
  }
  const existingIdx = state.devices.findIndex((item) => deviceRemovalKey(item) === deviceKey);
  const devices = [...state.devices];
  if (existingIdx >= 0) {
    const existing = devices[existingIdx]!;
    if ((existing.commandTopic || '') !== commandTopic || existing.protocol !== protocol) {
      throw validationError('Existing binding has incompatible configuration; reconfigure explicitly.', { mqttTopic: 'Binding conflict.' });
    }
    devices[existingIdx] = {
      ...existing,
      // Preserve workspace ID and user metadata on repeated import/sync.
      name: existing.name,
      roomId: existing.roomId,
      isFavorite: existing.isFavorite,
      category: existing.category,
      commandKey: existing.commandKey ?? legacyCommandKey,
      commandMapping: existing.commandMapping ?? (Object.keys(commandMapping).length > 0 ? commandMapping : undefined),
      capabilities: existing.capabilities ?? capabilities,
      coreManaged: true,
      traceparent,
    };
  } else {
    devices.push(device);
  }
  const nextRemovedKeys = data.forceReimport === true
    ? (state.removedDeviceKeys || []).filter((key) => key !== matchingTombstone && key !== deviceKey)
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
  let submitted = 0;
  let skipped = 0;
  let failed = 0;
  const details: string[] = [];
  for (const device of members) {
    let command;
    try {
      command = resolvePowerCommand(device);
    } catch {
      skipped += 1;
      details.push(`${device.name}: unsupported`);
      continue;
    }
    let core;
    try {
      core = context.requireCoreClient(userId, device.coreId || state.activeCoreId);
      requireCommandCore(device, core);
    } catch {
      failed += 1;
      details.push(`${device.name}: core unavailable`);
      continue;
    }
    try {
      if (command.kind === 'tuya') {
        const outcome = await context.dispatchDeviceSwitch(core, device, targetOn, traceparent);
        state = applyTuyaCommandSubmission(state, device.id, 'switch', targetOn, outcome);
      } else {
        await publishPowerCommand(core, command, targetOn, traceparent);
        state = context.applyDevicePower(state, device, targetOn, 'Group', traceparent);
      }
      submitted += 1;
    } catch (err) {
      failed += 1;
      details.push(`${device.name}: ${err instanceof Error ? err.message : 'publish failed'}`);
    }
  }
  skipped += group.deviceIds.length - members.length;
  return applyCommandFeedback(state, {
    action: 'group:toggle',
    submitted,
    skipped,
    failed,
    traceparent,
    details,
  }, group.name);
}
