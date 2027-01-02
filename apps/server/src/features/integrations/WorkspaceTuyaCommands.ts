import { applyCoreSnapshotToState, upsertTuyaCloudDevices } from '../telemetry/tuyaMapper.ts';
import { applyTuyaLocalDataToState } from '../telemetry/tuyaMapper.ts';
import { validationError, AppError } from '../../domain/errors.ts';
import { deviceRemovalKey, findMatchingRemovedKey, isDeviceRemoved, nowIso } from '@ruangkit/contracts';
import type { IRuangKitCoreClient, TuyaLanDiscoveryOptions } from '../../domain/ports.ts';
import type { ActivityLog, AppState, DeviceCategory, TuyaLocalVersion, TuyaRegion } from '@ruangkit/contracts';
import { clearRemovedBinding } from '../../domain/tombstones.ts';

export async function syncWorkspaceTuyaCloud(
  state: AppState,
  userId: string,
  coreId: string,
  traceparent: string,
  requireCoreClient: (userId: string, coreId: string) => IRuangKitCoreClient,
): Promise<AppState> {
  const core = requireCoreClient(userId, coreId);
  const snapshots = await core.syncTuyaCloud(traceparent);
  const next = upsertTuyaCloudDevices(state, snapshots, () => false, traceparent, core.id);
  try {
    const snapshot = await core.syncState(traceparent);
    return applyCoreSnapshotToState(next, snapshot, traceparent, core.id);
  } catch {
    return next;
  }
}

const authoritativeScanSeq = new Map<string, number>();

export async function discoverWorkspaceTuyaLocal(
  state: AppState,
  userId: string,
  coreId: string,
  traceparent: string,
  requireCoreClient: (userId: string, coreId: string) => IRuangKitCoreClient,
  options?: TuyaLanDiscoveryOptions,
  getLatestState?: () => Promise<AppState | undefined>,
): Promise<AppState> {
  const scopeKey = `${userId}::${coreId}`;
  const scanSeq = (authoritativeScanSeq.get(scopeKey) ?? 0) + 1;
  authoritativeScanSeq.set(scopeKey, scanSeq);
  const result = await requireCoreClient(userId, coreId).discoverTuyaLan(traceparent, options);
  const latest = (await getLatestState?.()) ?? state;
  if (authoritativeScanSeq.get(scopeKey) !== scanSeq) {
    return latest;
  }
  const cores = latest.cores.map((core) =>
    core.id === coreId
      ? {
          ...core,
          tuyaStatus: {
            ...core.tuyaStatus,
            discoveredLan: result.devices,
            discoveryDiagnostics: result.diagnostics,
          },
        }
      : core
  );
  const updateGlobal = !latest.activeCoreId || latest.activeCoreId === coreId;
  return {
    ...latest,
    cores,
    tuyaStatus: updateGlobal
      ? {
          ...latest.tuyaStatus,
          discoveredLan: result.devices,
          discoveryDiagnostics: result.diagnostics,
        }
      : latest.tuyaStatus,
  };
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
  const snapshots = await core.configureTuyaCloud({
    region,
    clientId,
    clientSecret,
    uid,
    ...(typeof data.localDailyBudget === 'number' ? { localDailyBudget: data.localDailyBudget } : {}),
    ...(typeof data.refreshCooldownSeconds === 'number' ? { refreshCooldownSeconds: data.refreshCooldownSeconds } : {}),
    ...(typeof data.enabled === 'boolean' ? { enabled: data.enabled } : {}),
  }, traceparent);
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
  const existingDevice = state.devices.find(
    (d) => d.coreId === core.id && d.protocol === 'tuya_local' && d.tuyaDeviceId === deviceId
  );
  const dpIndex = Number.isInteger(Number(data.dpIndex)) && Number(data.dpIndex) >= 1
    ? Number(data.dpIndex)
    : existingDevice?.tuyaLocalDpIndex;
  const dpCode = typeof data.dpCode === 'string' && data.dpCode.trim()
    ? data.dpCode.trim()
    : existingDevice?.tuyaDpCode;
  const explicitName = typeof data.name === 'string' && data.name.trim() ? data.name.trim() : undefined;
  const name = explicitName ?? existingDevice?.name;
  const roomId = typeof data.roomId === 'string' && data.roomId.trim()
    ? data.roomId.trim()
    : (existingDevice?.roomId ?? state.rooms[0]?.id);
  const category = (typeof data.category === 'string' && data.category.trim()
    ? (data.category.trim() as DeviceCategory)
    : undefined) ?? existingDevice?.category ?? 'switches';
  if (!deviceId) throw validationError('Tuya Device ID required.', { deviceId: 'Device ID required.' });
  const localTombstone = deviceRemovalKey({
    coreId: core.id, protocol: 'tuya_local', tuyaMode: 'local', tuyaDeviceId: deviceId,
  });
  const matchingTombstone = findMatchingRemovedKey(state.removedDeviceKeys, localTombstone);
  const wasTombstoned = Boolean(matchingTombstone);
  const explicitReconnect = data.forceReimport === true;
  if (wasTombstoned && !explicitReconnect) {
    throw new AppError(409, 'Conflict', 'This Tuya Local device was removed from the workspace. Confirm explicit reimport to reconnect it.', 'device-removed');
  }
  const importCloudKey = data.importCloudKey === true;
  const irProfile = typeof data.irProfile === 'string' && data.irProfile.trim() ? data.irProfile.trim() : undefined;
  const productKey = typeof data.productKey === 'string' && data.productKey.trim() ? data.productKey.trim() : undefined;
  const productId = typeof data.productId === 'string' && data.productId.trim() ? data.productId.trim() : undefined;
  const firmware = typeof data.firmware === 'string' && data.firmware.trim() ? data.firmware.trim() : undefined;
  const profileId = typeof data.profileId === 'string' && data.profileId.trim() ? data.profileId.trim() : undefined;
  const connected = await core.connectTuyaLocal({ deviceId, localKey, ip, version, name: explicitName, roomId, category, ...(dpIndex !== undefined ? { dpIndex } : {}), ...(dpCode ? { dpCode } : {}), importCloudKey, irProfile, productKey, productId, firmware, profileId }, traceparent);
  // Connect succeeded on Core; only now clear the matching tombstone before projection.
  const candidateState = wasTombstoned && explicitReconnect
    ? clearRemovedBinding({
        ...state,
        removedDeviceKeys: (state.removedDeviceKeys || []).filter((item) => item !== matchingTombstone && item !== localTombstone),
      }, matchingTombstone || localTombstone)
    : state;
  const dps = connected.dps;
  const capabilities = connected.capabilities;
  const applied = applyTuyaLocalDataToState(
    candidateState,
    { coreId: core.id, deviceId, dps, online: true, receivedAtIso: nowIso() },
    {
      name, roomId, category, ip, version,
      ...(dpIndex !== undefined ? { dpIndex } : {}),
      ...(dpCode ? { dpCode } : {}),
      ...(connected.canonicalDeviceId ? { canonicalDeviceId: connected.canonicalDeviceId } : {}),
      canonicalCoreId: core.id,
      ...(irProfile ? { irProfile } : {}),
      capabilities: capabilities ?? [],
    },
    traceparent
  );
  if (wasTombstoned && explicitReconnect) {
    const restored = applied.nextState.devices.find((d) =>
      d.coreId === core.id && d.protocol === 'tuya_local' && d.tuyaDeviceId === deviceId
    );
    if (!restored) {
      throw new AppError(409, 'Conflict', 'Tuya Local reconnect did not restore the expected device.', 'reimport-projection-failed');
    }
  }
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
  _userId: string,
  _data: Record<string, unknown>,
  _traceparent: string,
  _requireCoreClient: (userId: string, coreId: string) => IRuangKitCoreClient,
): Promise<AppState> {
  void state;
  // Local and Cloud are independent integrations. Silently switching/rebinding
  // an existing device is forbidden; clients must enroll/control each adapter
  // explicitly using its own canonical identity.
  throw new AppError(
    409,
    'Independent Tuya adapters',
    'Tuya Local and Tuya Cloud cannot be switched or rebound on the same logical device; enroll each adapter explicitly.',
    'tuya-mode-switch-unsupported'
  );
}

export async function refreshWorkspaceTuyaCloudDevice(
  state: AppState,
  userId: string,
  data: Record<string, unknown>,
  traceparent: string,
  requireCoreClient: (userId: string, coreId: string) => IRuangKitCoreClient,
): Promise<AppState> {
  const deviceId = String(data.deviceId ?? '');
  const device = state.devices.find((item) => item.id === deviceId);
  if (!device) throw new AppError(404, 'Not Found', 'Device not found.', 'device-not-found');
  const source = device.tuyaSource ?? device.tuyaMode;
  if (
    !device.tuyaDeviceId ||
    source !== 'cloud' ||
    device.tuyaMode !== 'cloud' ||
    device.protocol !== 'tuya_cloud' ||
    !device.coreId
  ) {
    throw new AppError(
      409,
      'Ambiguous Tuya Cloud device',
      'Manual Cloud refresh requires an explicit synchronized Cloud device with Core ownership.',
      'tuya-control-ambiguous'
    );
  }
  const canonical = device.tuyaCanonicalDeviceId;
  if (typeof canonical !== 'string' || !/^d_[A-Za-z0-9_-]+$/.test(canonical)) {
    throw new AppError(
      409,
      'Tuya Cloud unavailable',
      'Manual Cloud refresh requires a synchronized canonical Core device ID.',
      'tuya-control-unmapped'
    );
  }
  const core = requireCoreClient(userId, device.coreId || state.activeCoreId);
  if (device.tuyaCanonicalCoreId && device.tuyaCanonicalCoreId !== core.id) {
    throw new AppError(409, 'Tuya control unavailable', 'Canonical Core owner mismatch.', 'tuya-control-unmapped');
  }
  await core.refreshTuyaCloudDevice(canonical, { force: data.force === true }, traceparent);
  // Refresh is explicit. Reading Core's cached state is a local read only and
  // carries Core's real observation timestamps; no vendor request is added.
  try {
    const snapshot = await core.syncState(traceparent);
    return applyCoreSnapshotToState(state, snapshot, traceparent, core.id);
  } catch {
    return state;
  }
}

