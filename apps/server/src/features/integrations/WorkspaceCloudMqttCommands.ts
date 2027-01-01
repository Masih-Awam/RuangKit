import { AppError } from '../../domain/errors.ts';
import type { ICloudMqttBridge, ICoreRegistry } from '../../domain/ports.ts';
import type { ActivityLog, AppState } from '@ruangkit/contracts';

export async function syncWorkspaceCloudMqtt(
  userId: string,
  requestedKey: string,
  bridge: ICloudMqttBridge | undefined,
  registry: ICoreRegistry,
  traceparent: string,
): Promise<void> {
  if (!bridge) return;
  const existingBroker = bridge.getPersistedConfig(userId);
  if (existingBroker?.ownerId && existingBroker.ownerId !== userId) throw new AppError(403, 'Forbidden', 'Cloud MQTT configuration belongs to another account.', 'forbidden');
  const ownKeys = ((await registry.listNodesForOwner?.(userId)) ?? registry.listNodes())
    .map((node) => node.coreKey).filter((key): key is string => Boolean(key));
  if (requestedKey && !ownKeys.includes(requestedKey)) throw new AppError(404, 'Not Found', 'Core node not found.', 'core-not-found');
  for (const key of requestedKey ? [requestedKey] : ownKeys) {
    await bridge.publishCoreCommand(key, 'state:sync', {}, traceparent, userId).catch(() => {});
  }
}

function hasSameBrokerEndpoint(existingUrl: string | undefined, nextUrl: string): boolean {
  if (!existingUrl || !nextUrl) return false;
  try {
    const left = new URL(existingUrl);
    const right = new URL(nextUrl);
    return left.protocol === right.protocol && left.host.toLowerCase() === right.host.toLowerCase();
  } catch {
    return false;
  }
}

export async function configureWorkspaceCloudMqtt(
  state: AppState,
  userId: string,
  data: Record<string, unknown>,
  traceparent: string,
  bridge: ICloudMqttBridge | undefined,
  registry: ICoreRegistry,
  getOwnedClient: (userId: string, coreId: string) => ReturnType<ICoreRegistry['getClient']>,
  makeLog: (params: Omit<ActivityLog, 'id' | 'timestamp'>) => ActivityLog,
): Promise<AppState> {
  if (!bridge) throw new AppError(500, 'Bridge Unavailable', 'Cloud MQTT bridge is not initialized.', 'cloud-mqtt-unavailable');
  const brokerUrl = typeof data.brokerUrl === 'string' ? data.brokerUrl.trim() : '';
  const clientGroup = typeof data.clientGroup === 'string' && data.clientGroup.trim() ? data.clientGroup.trim() : 'ruangkit-cloud';
  const useSharedSub = data.useSharedSub !== false;
  const coalesceMs = Number(data.coalesceMs) || 120;
  const clearCredentials = data.clearCredentials === true;
  const existingBroker = bridge.getPersistedConfig(userId);
  if (existingBroker?.brokerUrl && existingBroker.ownerId !== userId) {
    throw new AppError(403, 'Forbidden', 'Cloud MQTT configuration belongs to another account.', 'forbidden');
  }

  const sameEndpoint = hasSameBrokerEndpoint(existingBroker?.brokerUrl, brokerUrl);
  const explicitUsername = typeof data.username === 'string' ? data.username.trim() : undefined;
  const explicitPassword = typeof data.password === 'string' ? data.password : undefined;

  const username = clearCredentials
    ? ''
    : explicitUsername !== undefined && explicitUsername !== ''
      ? explicitUsername
      : sameEndpoint
        ? (existingBroker?.username ?? '')
        : '';
  const password = clearCredentials
    ? ''
    : explicitPassword !== undefined && explicitPassword !== ''
      ? explicitPassword
      : sameEndpoint
        ? (existingBroker?.password ?? '')
        : '';

  const nextBroker = await bridge.configure({ brokerUrl, username, password, clientGroup, useSharedSub, ownerId: userId }, traceparent);
  let propagationFailedCount = 0;
  for (const node of (await registry.listNodesForOwner?.(userId)) ?? registry.listNodes()) {
    const client = getOwnedClient(userId, node.id);
    if (client && node.urlSet && node.status === 'connected') {
      try {
        await client.configureCloudMqtt(
          { brokerUrl, username, password, coreKey: client.getCoreKey() || undefined, coalesceMs },
          traceparent
        );
      } catch {
        propagationFailedCount += 1;
      }
    }
  }
  const statusLabel =
    nextBroker.status === 'error'
      ? 'Broker Error'
      : propagationFailedCount > 0
        ? `Configured (${propagationFailedCount} Core sync failed)`
        : nextBroker.status === 'connected'
          ? 'Connected'
          : 'Configured';
  const badgeTone =
    nextBroker.status === 'error'
      ? 'red'
      : propagationFailedCount > 0
        ? 'yellow'
        : 'green';
  return {
    ...state,
    cloudMqtt: nextBroker,
    activityLogs: [makeLog({
      deviceOrPlace: 'Cloud MQTT Broker',
      roomName: clientGroup,
      source: useSharedSub ? 'MQTT 5 $share' : 'MQTT',
      sourceDetail: brokerUrl,
      statusLabel,
      badgeTone,
      traceparent,
    }), ...state.activityLogs].slice(0, 60),
  };
}
