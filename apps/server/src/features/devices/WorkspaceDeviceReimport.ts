import { AppError, validationError } from '../../domain/errors.ts';
import { parseDeviceRemovalKey } from '@ruangkit/contracts';
import type { ActivityLog, AppState } from '@ruangkit/contracts';
import type { IRuangKitCoreClient } from '../../domain/ports.ts';
import { provisionWorkspaceDevice } from './WorkspaceDeviceIoCommands.ts';
import type { CoreStateSnapshot } from '../../domain/ports.ts';

/**
 * Explicit, authorized reimport of a tombstoned binding.
 * MQTT re-provisions the exact binding; Tuya/Zigbee restore only from cached Core
 * inventory fetched via local Core state (never automatic vendor polling).
 */
export async function restoreWorkspaceDevice(
  state: AppState,
  userId: string,
  data: Record<string, unknown>,
  traceparent: string,
  requireCoreClient: (userId: string, coreId: string) => IRuangKitCoreClient,
  ownsCore: (userId: string, coreId: string) => boolean,
  getRoomName: (state: AppState, roomId: string) => string,
  makeLog: (params: Omit<ActivityLog, 'id' | 'timestamp'>) => ActivityLog,
  applySnapshot: (
    state: AppState,
    snapshot: CoreStateSnapshot | null | undefined,
    traceparent?: string,
    coreId?: string
  ) => AppState,
): Promise<AppState> {
  const key = typeof data.key === 'string' ? data.key : '';
  const parsed = parseDeviceRemovalKey(key);
  if (!parsed || !(state.removedDeviceKeys || []).includes(key)) {
    throw validationError('Removed device binding not found.', { key: 'Select a removed device to restore.' });
  }
  if (!ownsCore(userId, parsed.coreId)) {
    throw new AppError(403, 'Forbidden', 'Core ownership required to restore this device.', 'forbidden');
  }
  const core = requireCoreClient(userId, parsed.coreId);
  if (core.id !== parsed.coreId) {
    throw new AppError(409, 'Conflict', 'Device is bound to a different Core.', 'core-mismatch');
  }
  if (data.forceReimport !== true) {
    throw validationError('Explicit restore confirmation required.', { key: 'Confirm restore before clearing the tombstone.' });
  }

  if (parsed.protocol === 'mqtt') {
    const commandTopic = typeof data.commandTopic === 'string' && data.commandTopic.trim()
      ? data.commandTopic.trim()
      : parsed.nativeId.endsWith('/data')
        ? `${parsed.nativeId.slice(0, -'/data'.length)}/set`
        : `${parsed.nativeId}/set`;
    return provisionWorkspaceDevice(state, userId, parsed.coreId, {
      ...data,
      name: typeof data.name === 'string' && data.name.trim() ? data.name.trim() : parsed.nativeId,
      protocol: 'mqtt',
      mqttTopic: parsed.nativeId,
      commandTopic,
      forceReimport: true,
    }, traceparent, requireCoreClient, getRoomName, makeLog);
  }

  // Local Core cached inventory only: no vendor API requests are issued here.
  const snapshot = await core.syncState(traceparent);
  const matched =
    (parsed.protocol === 'tuya_cloud' && snapshot?.tuyaCloudDevices?.some((d) => d.id === parsed.nativeId)) ||
    (parsed.protocol === 'tuya_local' && snapshot?.tuyaDevices?.some((d) => d.deviceId === parsed.nativeId)) ||
    (parsed.protocol === 'zigbee2mqtt' && snapshot?.zigbeeDevices?.some((d) => d.ieeeAddress === parsed.nativeId));
  if (!matched) {
    throw new AppError(
      409,
      'Conflict',
      'No cached Core inventory found for this removed device. Run explicit Core discovery or Sync Tuya Cloud first.',
      'reimport-inventory-missing'
    );
  }
  const cleared: AppState = {
    ...state,
    removedDeviceKeys: (state.removedDeviceKeys || []).filter((item) => item !== key),
  };
  const restored = applySnapshot(cleared, snapshot, traceparent, parsed.coreId);
  return {
    ...restored,
    activityLogs: [makeLog({
      deviceOrPlace: parsed.nativeId,
      roomName: getRoomName(state, data.roomId as string || ''),
      source: core.getName(),
      sourceDetail: `${parsed.protocol} cached Core inventory`,
      statusLabel: 'Restored',
      badgeTone: 'blue',
      traceparent,
    }), ...restored.activityLogs],
  };
}
