import { AppError, validationError } from '../domain/errors.ts';
import { nowIso } from '../../src/domain/standards.ts';
import type { IRuangKitCoreClient } from '../domain/ports.ts';
import type { AppState, Device } from '../../src/types/iot.ts';

interface DeviceIoContext {
  requireCoreClient(userId: string, coreId: string): IRuangKitCoreClient;
  dispatchDeviceSwitch(core: IRuangKitCoreClient, device: Device, nextOn: boolean, traceparent: string): Promise<void>;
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
  const nextOn = !device.isOn;
  await context.dispatchDeviceSwitch(core, device, nextOn, traceparent);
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
  if ((device.protocol === 'tuya_local' || device.tuyaMode === 'local') && device.tuyaDeviceId) {
    await core.setTuyaLocalDps(device.tuyaDeviceId, 2, level, traceparent);
  } else if ((device.protocol === 'tuya_cloud' || device.tuyaDeviceId) && device.tuyaDeviceId) {
    await core.sendTuyaCloudCommands(device.tuyaDeviceId, [{ code: 'bright_value_v2', value: Math.round((level / 100) * 1000) }], traceparent);
  } else if (device.protocol === 'zigbee2mqtt') {
    await core.sendZigbeeCommand(device.ieeeAddress || device.name, { brightness: Math.round((level / 100) * 254) }, traceparent);
  } else if (device.commandTopic) {
    await core.publishMqtt(device.commandTopic, { [device.commandKey || 'level']: level }, traceparent);
  }
  return {
    ...state,
    devices: state.devices.map((item) => item.id === deviceId
      ? { ...item, level, isOn: level > 0, lastSeen: nowIso(), traceparent }
      : item),
  };
}
