import { describe, it, expect } from 'vitest';
import { createInitialAppState } from '../../../src/domain/workspaceFactory.ts';
import { applyCoreZigbeeDataToState } from '../../../src/features/telemetry/zigbeeMapper.ts';
import { deviceRemovalKey } from '@ruangkit/contracts';
import type { AppState } from '@ruangkit/contracts';

function emptyState(): AppState {
  return createInitialAppState({ name: 'Raka', email: 'raka@ruangkit.io' }, [], '');
}

function event(coreId: string, overrides: Record<string, unknown> = {}) {
  return {
    coreId,
    ieeeAddress: '0xaabbccdd',
    friendlyName: 'Hall Lamp',
    online: true,
    metrics: { state: 'ON', brightness: 100, linkquality: 180 },
    receivedAtIso: '2026-01-01T00:00:00Z',
    ...overrides,
  };
}

describe('server/telemetry/zigbeeMapper - Core-scoped identity', () => {
  it('creates distinct IDs for identical IEEE address on two Cores with independent telemetry and removal', () => {
    let state = emptyState();
    const first = applyCoreZigbeeDataToState(state, event('core-a'));
    state = first.nextState;
    const second = applyCoreZigbeeDataToState(state, event('core-b', { friendlyName: 'Kitchen Lamp', metrics: { state: 'OFF' } }));
    state = second.nextState;

    const devA = state.devices.find((d) => d.coreId === 'core-a')!;
    const devB = state.devices.find((d) => d.coreId === 'core-b')!;
    expect(state.devices).toHaveLength(2);
    expect(devA.id).toBe('core-zb-core-a-0xaabbccdd');
    expect(devB.id).toBe('core-zb-core-b-0xaabbccdd');
    expect(devA.id).not.toBe(devB.id);
    expect(devA.name).toBe('Hall Lamp');
    expect(devB.name).toBe('Kitchen Lamp');
    expect(devA.isOn).toBe(true);
    expect(devB.isOn).toBe(false);

    // Updating Core A never touches Core B, and user rename on Core A survives telemetry.
    const renamed = { ...state, devices: state.devices.map((d) => d.id === devA.id ? { ...d, name: 'My Hall Lamp' } : d) };
    const updated = applyCoreZigbeeDataToState(renamed, event('core-a', { friendlyName: 'Renamed By Bridge', metrics: { state: 'OFF' } })).nextState;
    expect(updated.devices.find((d) => d.id === devA.id)?.name).toBe('My Hall Lamp');
    expect(updated.devices.find((d) => d.id === devA.id)?.isOn).toBe(false);
    expect(updated.devices.find((d) => d.id === devB.id)?.isOn).toBe(false);

    // Tombstoning Core A leaves Core B untouched and prevents Core A rediscovery.
    const keyA = deviceRemovalKey(devA);
    const removed = {
      ...updated,
      devices: updated.devices.filter((d) => d.id !== devA.id),
      removedDeviceKeys: [keyA],
    };
    const rediscovered = applyCoreZigbeeDataToState(removed, event('core-a', { receivedAtIso: '2026-01-01T00:01:00Z' })).nextState;
    expect(rediscovered.devices.some((d) => d.coreId === 'core-a')).toBe(false);
    expect(rediscovered.devices.some((d) => d.id === devB.id)).toBe(true);
  });

  it('preserves legacy unbound IDs on deterministic first adoption without cross-Core adoption', () => {
    const legacy: AppState = {
      ...emptyState(),
      devices: [{
        id: 'custom-zb-id', name: 'Existing Relay', roomId: '', category: 'switches',
        protocol: 'zigbee2mqtt', isOn: true, isFavorite: false, online: true,
        signalStrength: -50, lastSeen: '', ieeeAddress: '0xaabbccdd',
      }],
    };
    const adopted = applyCoreZigbeeDataToState(legacy, event('core-a', { metrics: { state: 'OFF' } })).nextState;
    expect(adopted.devices).toHaveLength(1);
    expect(adopted.devices[0]?.id).toBe('custom-zb-id');
    expect(adopted.devices[0]?.coreId).toBe('core-a');
    expect(adopted.devices[0]?.isOn).toBe(false);

    const secondCore = applyCoreZigbeeDataToState(adopted, event('core-b', { metrics: { state: 'ON' } })).nextState;
    expect(secondCore.devices).toHaveLength(2);
    expect(secondCore.devices[0]?.id).toBe('custom-zb-id');
    expect(secondCore.devices[0]?.coreId).toBe('core-a');
    expect(secondCore.devices[1]?.id).toBe('core-zb-core-b-0xaabbccdd');
  });

  it('keeps observed power/signal undefined when unobserved and preserves measured zero', () => {
    const noPower = applyCoreZigbeeDataToState(emptyState(), event('core-a', { metrics: { state: 'ON', linkquality: 180 } })).nextState;
    expect(noPower.devices[0]?.wattage).toBeUndefined();
    expect(noPower.devices[0]?.signalStrength).toBe(-40);
    const zeroPower = applyCoreZigbeeDataToState(emptyState(), event('core-a', { metrics: { state: 'ON', power: 0 } })).nextState;
    expect(zeroPower.devices[0]?.wattage).toBe(0);
    // Legacy name-derived commandTopic does not authorize power/level.
    expect(zeroPower.devices[0]?.capabilities).toBeUndefined();
    expect(zeroPower.devices[0]?.commandTopic).toBe('zigbee2mqtt/Hall Lamp/set');
  });
});
