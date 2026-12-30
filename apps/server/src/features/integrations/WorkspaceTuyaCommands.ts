import { upsertTuyaCloudDevices } from '../telemetry/tuyaMapper.ts';
import { applyTuyaLocalDataToState } from '../telemetry/tuyaMapper.ts';
import { validationError, AppError } from '../../domain/errors.ts';
import { nowIso } from '@ruangkit/contracts';
import type { IRuangKitCoreClient } from '../../domain/ports.ts';
import type { ActivityLog, AppState, DeviceCategory, TuyaLocalVersion, TuyaRegion } from '@ruangkit/contracts';

export async function syncWorkspaceTuyaCloud(
  state: AppState,
  userId: string,
  coreId: string,
  traceparent: string,
  requireCoreClient: (userId: string, coreId: string) => IRuangKitCoreClient,
): Promise<AppState> {
  const core = requireCoreClient(userId, coreId);
  const snapshots = await core.syncTuyaCloud(traceparent);
  return upsertTuyaCloudDevices(state, snapshots, () => false, traceparent, core.id);
}

export async function discoverWorkspaceTuyaLocal(
  state: AppState,
  userId: string,
  coreId: string,
  traceparent: string,
  requireCoreClient: (userId: string, coreId: string) => IRuangKitCoreClient,
): Promise<AppState> {
  const discovered = await requireCoreClient(userId, coreId).discoverTuyaLan(traceparent);
  return { ...state, tuyaStatus: { ...state.tuyaStatus, discoveredLan: discovered } };
}

export async function configureWorkspaceTuyaCloud(
  state: AppState,
  userId: string,
  coreId: string,
  data: Record<string, unknown>,
  traceparent: string,
  requireCoreClient: (userId: string, coreId: string) => IRuangKitCoreClient,
  makeLog: (params: Omit<ActivityLog, 'id' | 'timestamp'>) => ActivityLog,
): Promise<AppState> {
  const region = (typeof data.region === 'string' ? data.region : 'sg') as TuyaRegion;
  const clientId = typeof data.clientId === 'string' ? data.clientId.trim() : '';
  const clientSecret = typeof data.clientSecret === 'string' ? data.clientSecret.trim() : '';
  const uid = typeof data.uid === 'string' ? data.uid.trim() : undefined;
  const fieldErrors: Record<string, string> = {};
  if (!clientId) fieldErrors.clientId = 'Access ID required.';
  if (!clientSecret) fieldErrors.clientSecret = 'Access Secret required.';
  if (Object.keys(fieldErrors).length) throw validationError(Object.values(fieldErrors)[0], fieldErrors);
  const core = requireCoreClient(userId, coreId);
  const snapshots = await core.configureTuyaCloud({ region, clientId, clientSecret, uid }, traceparent);
  const next = upsertTuyaCloudDevices(state, snapshots, () => false, traceparent, core.id);
  return {
    ...next,
    activityLogs: [makeLog({ deviceOrPlace: 'Tuya Cloud', roomName: core.getName(), source: core.getName(), sourceDetail: `${snapshots.length} synced`, statusLabel: 'Connected', badgeTone: 'green', traceparent }), ...next.activityLogs].slice(0, 60),
  };
}

export async function connectWorkspaceTuyaLocal(
  state: AppState,
  userId: string,
  coreId: string,
  data: Record<string, unknown>,
  traceparent: string,
  requireCoreClient: (userId: string, coreId: string) => IRuangKitCoreClient,
  getRoomName: (state: AppState, roomId: string) => string,
  makeLog: (params: Omit<ActivityLog, 'id' | 'timestamp'>) => ActivityLog,
): Promise<AppState> {
  const core = requireCoreClient(userId, coreId);
  const deviceId = String(data.deviceId ?? '').trim();
  const localKey = typeof data.localKey === 'string' ? data.localKey.trim() : '';
  const ip = typeof data.ip === 'string' ? data.ip.trim() : undefined;
  const version = (typeof data.version === 'string' ? data.version : '3.3') as TuyaLocalVersion;
  const dpIndex = Number(data.dpIndex) || 1;
  const dpCode = typeof data.dpCode === 'string' ? data.dpCode.trim() : 'switch_1';
  const name = typeof data.name === 'string' && data.name.trim() ? data.name.trim() : undefined;
  const roomId = typeof data.roomId === 'string' ? data.roomId : state.rooms[0]?.id;
  const category = (data.category as DeviceCategory) || 'switches';
  if (!deviceId) throw validationError('Tuya Device ID required.', { deviceId: 'Device ID required.' });
  const importCloudKey = data.importCloudKey === true;
  const irProfile = typeof data.irProfile === 'string' && data.irProfile.trim() ? data.irProfile.trim() : undefined;
  const productKey = typeof data.productKey === 'string' && data.productKey.trim() ? data.productKey.trim() : undefined;
  const productId = typeof data.productId === 'string' && data.productId.trim() ? data.productId.trim() : undefined;
  const firmware = typeof data.firmware === 'string' && data.firmware.trim() ? data.firmware.trim() : undefined;
  const profileId = typeof data.profileId === 'string' && data.profileId.trim() ? data.profileId.trim() : undefined;
  const dps = await core.connectTuyaLocal({ deviceId, localKey, ip, version, name, roomId, category, dpIndex, dpCode, importCloudKey, irProfile, productKey, productId, firmware, profileId }, traceparent);
  const applied = applyTuyaLocalDataToState(state, { coreId: core.id, deviceId, dps, online: true, receivedAtIso: nowIso() }, { name, roomId, category, ip, version, dpIndex, dpCode }, traceparent);
  return {
    ...applied.nextState,
    activityLogs: [makeLog({
      deviceOrPlace: name || `Tuya ${deviceId.slice(-4)}`,
      roomName: getRoomName(state, roomId || 'all'),
      source: `${core.getName()} · v${version}`,
      sourceDetail: ip || 'LAN TCP 6668',
      statusLabel: 'Connected',
      badgeTone: 'green',
      traceparent,
    }), ...applied.nextState.activityLogs].slice(0, 60),
  };
}

export async function switchWorkspaceTuyaMode(
  state: AppState,
  userId: string,
  data: Record<string, unknown>,
  traceparent: string,
  requireCoreClient: (userId: string, coreId: string) => IRuangKitCoreClient,
): Promise<AppState> {
  const deviceId = String(data.deviceId ?? '');
  const nextMode = data.mode === 'local' ? 'local' : 'cloud';
  const device = state.devices.find((item) => item.id === deviceId);
  if (!device || !device.tuyaDeviceId) throw new AppError(404, 'Not Found', 'Tuya device not found.', 'device-not-found');
  const core = requireCoreClient(userId, device.coreId || state.activeCoreId);
  if (nextMode === 'local') {
    await core.connectTuyaLocal({
      deviceId: device.tuyaDeviceId,
      localKey: typeof data.localKey === 'string' ? data.localKey.trim() : '',
      ip: device.tuyaLocalIp,
      version: device.tuyaLocalVersion ?? '3.3',
      name: device.name,
      dpIndex: device.tuyaLocalDpIndex ?? 1,
      dpCode: device.tuyaDpCode ?? 'switch_1',
    }, traceparent);
  }
  return {
    ...state,
    devices: state.devices.map((item) => item.id === deviceId
      ? { ...item, tuyaMode: nextMode, protocol: nextMode === 'local' ? 'tuya_local' : 'tuya_cloud', coreManaged: true }
      : item),
  };
}
