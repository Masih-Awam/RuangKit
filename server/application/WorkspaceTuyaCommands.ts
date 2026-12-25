import { upsertTuyaCloudDevices } from '../domain/tuyaMapper.ts';
import type { IRuangKitCoreClient } from '../domain/ports.ts';
import type { AppState } from '../../src/types/iot.ts';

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
