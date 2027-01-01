import { AppError, validationError } from '../../domain/errors.ts';
import { applyCoreSnapshotToState } from '../telemetry/tuyaMapper.ts';
import { nowIso } from '@ruangkit/contracts';
import type { IRuangKitCoreClient, ICoreRegistry } from '../../domain/ports.ts';
import type { AppState } from '@ruangkit/contracts';
import { isValidCoreKey } from '../../infrastructure/envConfig.ts';
import { createInitialAppState } from '../../domain/workspaceFactory.ts';
import { normalizeRuleActions } from '../../domain/automationCatalog.ts';

async function saveWorkspaceCore(
  state: AppState,
  userId: string,
  data: Record<string, unknown>,
  traceparent: string,
  registry: ICoreRegistry,
  configure: boolean,
): Promise<AppState> {
  const name = typeof data.name === 'string' ? data.name.trim() : configure ? undefined : '';
  const url = typeof data.url === 'string' ? data.url.trim() : '';
  const token = typeof data.token === 'string' ? data.token.trim() : configure ? undefined : '';
  const coreKey = typeof data.coreKey === 'string' ? data.coreKey.trim() : '';
  const transportMode: 'http' | 'cloud-mqtt' | 'hybrid' =
    url && coreKey ? 'hybrid' : url ? 'http' : coreKey ? 'cloud-mqtt' : 'http';

  if (configure) {
    if (!url && !coreKey) throw validationError('Enter Core Domain URL (or a Cloud MQTTS Core Key).', { url: 'Enter Core Domain URL (or a Cloud MQTTS Core Key).' });
    if (coreKey && !isValidCoreKey(coreKey)) throw validationError('Core Key must be 3-48 chars [a-zA-Z0-9_-].', { coreKey: 'Core Key must be 3-48 chars [a-zA-Z0-9_-].' });
  } else {
    const fieldErrors: Record<string, string> = {};
    if (!name || name.length < 2) fieldErrors.name = 'Core name min 2 characters.';
    if (!url && !coreKey) fieldErrors.url = 'Enter Core Domain URL (or a Cloud MQTTS Core Key).';
    if (url && !token) fieldErrors.token = 'Core Bearer token required.';
    if (coreKey && !isValidCoreKey(coreKey)) fieldErrors.coreKey = 'Core Key must be 3-48 chars [a-zA-Z0-9_-].';
    if (Object.keys(fieldErrors).length > 0) throw validationError(Object.values(fieldErrors)[0], fieldErrors);
  }

  const result = await registry.addOrConfigureCore({
    ...(configure ? { id: typeof data.coreId === 'string' && data.coreId.trim() ? data.coreId.trim() : state.activeCoreId } : {}),
    name,
    url: url || undefined,
    token: configure ? url ? token : undefined : token || undefined,
    coreKey: coreKey || undefined,
    transportMode,
    ownerId: userId,
  }, traceparent);
  let next = result.snapshot ? applyCoreSnapshotToState(state, result.snapshot, traceparent, result.client.id) : state;
  const status = result.client.getStatus();
  const sourceDetail = status.urlDisplay || result.client.getCoreKey() || coreKey || (configure ? 'Core' : url);
  next = {
    ...next,
    activeCoreId: result.client.id,
    activityLogs: [{
      id: `log-${crypto.randomUUID()}`,
      timestamp: nowIso(),
      deviceOrPlace: result.client.getName(),
      roomName: 'Edge Node',
      source: url ? 'RuangKitCore' : 'Cloud MQTT',
      sourceDetail,
      statusLabel: configure ? 'Connected' : status.status === 'connected' ? 'Connected' : 'Linked',
      badgeTone: 'green' as const,
      traceparent,
    }, ...next.activityLogs].slice(0, 60),
  };
  return next;
}

export function addWorkspaceCore(state: AppState, userId: string, data: Record<string, unknown>, traceparent: string, registry: ICoreRegistry): Promise<AppState> {
  return saveWorkspaceCore(state, userId, data, traceparent, registry, false);
}

export function configureWorkspaceCore(state: AppState, userId: string, data: Record<string, unknown>, traceparent: string, registry: ICoreRegistry): Promise<AppState> {
  return saveWorkspaceCore(state, userId, data, traceparent, registry, true);
}

export function selectWorkspaceCore(
  state: AppState,
  userId: string,
  coreId: string,
  getOwnedClient: (userId: string, coreId: string) => IRuangKitCoreClient | undefined,
): AppState {
  if (!getOwnedClient(userId, coreId)) throw validationError('Core node not found.', { coreId: 'Select a valid Core node.' });
  return { ...state, activeCoreId: coreId };
}

export async function removeWorkspaceCore(
  state: AppState,
  userId: string,
  coreId: string,
  registry: ICoreRegistry,
  ownsCore: (userId: string, coreId: string) => boolean,
): Promise<AppState> {
  if (!ownsCore(userId, coreId) || !(await registry.removeCore(coreId))) throw new AppError(404, 'Not Found', 'Core node not found.', 'core-not-found');
  const defaultId = (await registry.listNodesForOwner?.(userId))?.[0]?.id ?? '';
  const devices = state.devices.filter((device) => device.coreId !== coreId);
  const microcontrollers = state.microcontrollers.filter((mcu) => mcu.coreId !== coreId);
  const keptDeviceIds = new Set(devices.map((device) => device.id));
  const keptMcuIds = new Set(microcontrollers.map((mcu) => mcu.id));
  const invalidRule = (rule: AppState['automations'][number]): boolean =>
    (rule.trigger.sourceId !== '' && !keptDeviceIds.has(rule.trigger.sourceId) && !keptMcuIds.has(rule.trigger.sourceId)) ||
    normalizeRuleActions(rule).some((action) =>
      action.type !== 'scene' && !keptDeviceIds.has(action.targetId) && !keptMcuIds.has(action.targetId)
    );
  return {
    ...state,
    activeCoreId: state.activeCoreId === coreId ? defaultId : state.activeCoreId,
    devices,
    deviceGroups: state.deviceGroups.map((group) => ({ ...group, deviceIds: group.deviceIds.filter((id) => keptDeviceIds.has(id)) })),
    microcontrollers,
    coreLogs: state.coreLogs.filter((entry) => entry.coreId !== coreId),
    automations: state.automations.map((rule) =>
      invalidRule(rule) ? { ...rule, enabled: false, disabledReason: 'A device or node on this Core was removed.' } : rule
    ),
    scenes: state.scenes.map((scene) => ({
      ...scene,
      actions: scene.actions.filter((action) => keptDeviceIds.has(action.targetId) || keptMcuIds.has(action.targetId)),
    })),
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

export async function clearWorkspaceCoreLogs(
  state: AppState,
  userId: string,
  rawCoreId: unknown,
  registry: ICoreRegistry,
  ownsCore: (userId: string, coreId: string) => boolean,
): Promise<AppState> {
  const target = typeof rawCoreId === 'string' && rawCoreId ? rawCoreId : undefined;
  if (target && !ownsCore(userId, target)) throw new AppError(404, 'Not Found', 'Core node not found.', 'core-not-found');
  if (target) await registry.clearAllCachedLogs(target);
  else for (const node of (await registry.listNodesForOwner?.(userId)) ?? registry.listNodes()) await registry.clearAllCachedLogs(node.id);
  return { ...state, coreLogs: target ? state.coreLogs.filter((entry) => entry.coreId !== target) : [] };
}

export async function resetWorkspaceState(
  user: { name?: string; email?: string } | undefined,
  userId: string,
  registry: ICoreRegistry,
): Promise<AppState> {
  const cores = (await registry.listNodesForOwner?.(userId)) ?? registry.listNodes(new Map());
  return createInitialAppState(
    { name: user?.name ?? 'User', email: user?.email ?? 'user@ruangkit.io' },
    cores,
    cores[0]?.id ?? '',
  );
}
