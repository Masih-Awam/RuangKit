import { AppError, validationError } from '../../domain/errors.ts';
import {
  deviceRemovalKey,
  findMatchingRemovedKey,
  isDeviceRemoved,
  parseDeviceRemovalKey,
} from '@ruangkit/contracts';
import type { ActivityLog, AppState, DeviceCommandMapping } from '@ruangkit/contracts';
import type { CoreStateSnapshot, IRuangKitCoreClient } from '../../domain/ports.ts';
import { sanitizeMappedCapabilities } from '../../domain/capabilities.ts';
import { clearRemovedBinding } from '../../domain/tombstones.ts';
import { provisionWorkspaceDevice } from './WorkspaceDeviceIoCommands.ts';

/**
 * Explicit, authorized reimport of a tombstoned binding.
 * MQTT re-provisions the exact captured/configured binding (including absent command topics and
 * authoritative capabilities, never guessed defaults); Tuya/Zigbee restore only from cached Core
 * inventory via local Core state and only when the exact target projection exists.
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
  const matchingKey = findMatchingRemovedKey(state.removedDeviceKeys, key);
  if (!parsed || !matchingKey) {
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
  const binding = state.removedDeviceBindings?.[matchingKey];
  const mode =
    parsed.mode ||
    (parsed.protocol === 'tuya_local' ? 'local' : parsed.protocol === 'tuya_cloud' ? 'cloud' : '');
  const canonicalKey = deviceRemovalKey({
    coreId: parsed.coreId,
    protocol: parsed.protocol as 'mqtt',
    ...(mode ? { tuyaMode: mode as 'local' | 'cloud' } : {}),
    ...(parsed.protocol === 'tuya_cloud' || parsed.protocol === 'tuya_local'
      ? { tuyaDeviceId: parsed.nativeId }
      : parsed.protocol === 'zigbee2mqtt'
        ? { ieeeAddress: parsed.nativeId }
        : { mqttTopic: parsed.nativeId }),
  });
  const matchesRestored = (device: AppState['devices'][number]): boolean =>
    deviceRemovalKey(device) === canonicalKey;

  if (parsed.protocol === 'mqtt') {
    const explicitCommandTopic = typeof data.commandTopic === 'string' && data.commandTopic.trim()
      ? data.commandTopic.trim()
      : binding?.commandTopic;
    const explicitMapping = data.commandMapping && typeof data.commandMapping === 'object' && !Array.isArray(data.commandMapping)
      ? data.commandMapping as DeviceCommandMapping
      : binding?.commandMapping;
    const explicitCommandKey = typeof data.commandKey === 'string' && data.commandKey.trim()
      ? data.commandKey.trim()
      : binding?.commandKey;
    const explicitCapabilities = data.capabilities !== undefined
      ? sanitizeMappedCapabilities(data.capabilities)
      : binding?.capabilities !== undefined
        ? sanitizeMappedCapabilities(binding.capabilities)
        : undefined;
    const provisioned = await provisionWorkspaceDevice(state, userId, parsed.coreId, {
      name: typeof data.name === 'string' && data.name.trim() ? data.name.trim() : binding?.name || parsed.nativeId,
      roomId: typeof data.roomId === 'string' ? data.roomId : binding?.roomId,
      category: binding?.category || (data.category as AppState['devices'][number]['category'] | undefined),
      protocol: 'mqtt',
      mqttTopic: parsed.nativeId,
      // null records intentional absence of a command topic; never guess one from the telemetry topic.
      commandTopic: explicitCommandTopic === undefined ? null : explicitCommandTopic,
      ...(explicitCommandKey ? { commandKey: explicitCommandKey } : {}),
      ...(explicitMapping ? { commandMapping: explicitMapping } : {}),
      ...(explicitCapabilities ? { capabilities: explicitCapabilities } : {}),
      ...(data.powerContract ? { powerContract: data.powerContract } : {}),
      forceReimport: true,
    }, traceparent, requireCoreClient, getRoomName, makeLog);
    const restoredTarget = provisioned.devices.find(matchesRestored);
    if (!restoredTarget || isDeviceRemoved(provisioned.removedDeviceKeys, canonicalKey)) {
      throw new AppError(409, 'Conflict', 'MQTT restore did not restore the exact binding.', 'reimport-projection-failed');
    }
    return clearRemovedBinding({
      ...provisioned,
      removedDeviceKeys: (provisioned.removedDeviceKeys || []).filter((item) =>
        item !== matchingKey && item !== key && item !== canonicalKey
      ),
    }, matchingKey);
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
  // Transactional: clear tombstone only on a projected state containing the exact scoped binding.
  const cleared = clearRemovedBinding({
    ...state,
    removedDeviceKeys: (state.removedDeviceKeys || []).filter((item) =>
      item !== matchingKey && item !== key && item !== canonicalKey
    ),
  }, matchingKey);
  const projected = applySnapshot(cleared, snapshot, traceparent, parsed.coreId);
  const restoredTarget = projected.devices.find(matchesRestored);
  if (!restoredTarget || isDeviceRemoved(projected.removedDeviceKeys, canonicalKey)) {
    throw new AppError(409, 'Conflict', 'Cached inventory did not restore the exact binding.', 'reimport-projection-failed');
  }
  return {
    ...projected,
    activityLogs: [makeLog({
      deviceOrPlace: restoredTarget.name || parsed.nativeId,
      roomName: getRoomName(state, typeof data.roomId === 'string' ? data.roomId : restoredTarget.roomId),
      source: core.getName(),
      sourceDetail: `${parsed.protocol} cached Core inventory`,
      statusLabel: 'Restored',
      badgeTone: 'blue',
      traceparent,
    }), ...projected.activityLogs],
  };
}
