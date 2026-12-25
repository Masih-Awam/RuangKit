import { AppError } from '../domain/errors.ts';
import type { ICloudMqttBridge, ICoreRegistry } from '../domain/ports.ts';

export async function syncWorkspaceCloudMqtt(
  userId: string,
  requestedKey: string,
  bridge: ICloudMqttBridge | undefined,
  registry: ICoreRegistry,
  traceparent: string,
): Promise<void> {
  if (!bridge) return;
  const existingBroker = bridge.getPersistedConfig();
  if (existingBroker?.ownerId !== userId) throw new AppError(403, 'Forbidden', 'Cloud MQTT configuration belongs to another account.', 'forbidden');
  const ownKeys = (registry.listNodesForOwner?.(userId) ?? registry.listNodes())
    .map((node) => node.coreKey).filter((key): key is string => Boolean(key));
  if (requestedKey && !ownKeys.includes(requestedKey)) throw new AppError(404, 'Not Found', 'Core node not found.', 'core-not-found');
  for (const key of requestedKey ? [requestedKey] : ownKeys) {
    await bridge.publishCoreCommand(key, 'state:sync', {}, traceparent).catch(() => {});
  }
}
