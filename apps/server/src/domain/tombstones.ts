import type { AppState, RemovedDeviceBinding } from '@ruangkit/contracts';

/** Pure tombstone helpers shared across device, reimport and integration flows. */

export function clearRemovedBinding(state: AppState, key: string): AppState {
  const bindings = state.removedDeviceBindings;
  if (!bindings || !(key in bindings)) return state;
  const next = { ...bindings };
  delete next[key];
  return { ...state, removedDeviceBindings: next };
}

export function captureRemovedBinding(
  target: AppState['devices'][number],
  key: string
): RemovedDeviceBinding {
  return {
    coreId: target.coreId || '',
    protocol: target.protocol,
    mode: target.tuyaMode || '',
    nativeId: target.tuyaDeviceId || target.ieeeAddress || target.mqttTopic || target.commandTopic || target.id,
    ...(target.mqttTopic ? { mqttTopic: target.mqttTopic } : {}),
    ...(target.commandTopic ? { commandTopic: target.commandTopic } : {}),
    ...(target.commandKey ? { commandKey: target.commandKey } : {}),
    ...(target.commandMapping ? { commandMapping: target.commandMapping } : {}),
    ...(target.capabilities ? { capabilities: target.capabilities } : {}),
    name: target.name,
    roomId: target.roomId,
    category: target.category,
  };
}
