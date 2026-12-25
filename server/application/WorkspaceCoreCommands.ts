import { AppError, validationError } from '../domain/errors.ts';
import { applyCoreSnapshotToState } from '../domain/tuyaMapper.ts';
import type { IRuangKitCoreClient, ICoreRegistry } from '../domain/ports.ts';
import type { AppState } from '../../src/types/iot.ts';

export function selectWorkspaceCore(
  state: AppState,
  userId: string,
  coreId: string,
  getOwnedClient: (userId: string, coreId: string) => IRuangKitCoreClient | undefined,
): AppState {
  if (!getOwnedClient(userId, coreId)) throw validationError('Core node not found.', { coreId: 'Select a valid Core node.' });
  return { ...state, activeCoreId: coreId };
}

export function removeWorkspaceCore(
  state: AppState,
  userId: string,
  coreId: string,
  registry: ICoreRegistry,
  ownsCore: (userId: string, coreId: string) => boolean,
): AppState {
  if (!ownsCore(userId, coreId) || !registry.removeCore(coreId)) throw new AppError(404, 'Not Found', 'Core node not found.', 'core-not-found');
  const defaultId = registry.listNodesForOwner?.(userId)[0]?.id ?? '';
  const devices = state.devices.filter((device) => device.coreId !== coreId);
  const keptDeviceIds = new Set(devices.map((device) => device.id));
  return {
    ...state,
    activeCoreId: state.activeCoreId === coreId ? defaultId : state.activeCoreId,
    devices,
    deviceGroups: state.deviceGroups.map((group) => ({ ...group, deviceIds: group.deviceIds.filter((id) => keptDeviceIds.has(id)) })),
    microcontrollers: state.microcontrollers.filter((mcu) => mcu.coreId !== coreId),
    coreLogs: state.coreLogs.filter((entry) => entry.coreId !== coreId),
  };
}

export async function syncWorkspaceCore(
  state: AppState,
  userId: string,
  coreId: string,
  traceparent: string,
  requireClient: (userId: string, coreId: string) => IRuangKitCoreClient,
): Promise<AppState> {
  const client = requireClient(userId, coreId);
  return applyCoreSnapshotToState(state, await client.syncState(traceparent), traceparent, client.id);
}

export function clearWorkspaceCoreLogs(
  state: AppState,
  userId: string,
  rawCoreId: unknown,
  registry: ICoreRegistry,
  ownsCore: (userId: string, coreId: string) => boolean,
): AppState {
  const target = typeof rawCoreId === 'string' && rawCoreId ? rawCoreId : undefined;
  if (target && !ownsCore(userId, target)) throw new AppError(404, 'Not Found', 'Core node not found.', 'core-not-found');
  if (target) registry.clearAllCachedLogs(target);
  else for (const node of registry.listNodesForOwner?.(userId) ?? registry.listNodes()) registry.clearAllCachedLogs(node.id);
  return { ...state, coreLogs: target ? state.coreLogs.filter((entry) => entry.coreId !== target) : [] };
}
