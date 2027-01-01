import { describe, it, expect } from 'vitest';
import { ingestMqttPacketIntoState } from '../../../src/features/telemetry/telemetryMappers.ts';
import { createInitialAppState } from '../../../src/domain/workspaceFactory.ts';
import { deviceRemovalKey } from '@ruangkit/contracts';

function emptyState() {
  return createInitialAppState({ name: 'Raka', email: 'raka@ruangkit.io' }, [], '');
}

describe('server/telemetry/telemetryMappers - tombstone and user metadata authority', () => {
  it('does not resurrect a removed MQTT device and preserves user name/category/favorite across rediscovery', async () => {
    const first = ingestMqttPacketIntoState(emptyState(), {
      coreId: 'core-1', topic: 'home/0xaabbccdd/data',
      payloadText: JSON.stringify({ temperature: 24, linkquality: 180 }),
      receivedAtIso: '2026-01-01T00:00:00Z',
    })!;
    const created = first.nextState.devices[0]!;
    expect(created.wattage).toBeUndefined();
    expect(created.signalStrength).toBe(180);

    const customized = {
      ...first.nextState,
      devices: first.nextState.devices.map((d) => d.id === created.id
        ? { ...d, name: 'My renamed sensor', category: 'meters' as const, isFavorite: false, roomId: 'room-custom' }
        : d),
    };
    const second = ingestMqttPacketIntoState(customized, {
      coreId: 'core-1', topic: 'home/0xaabbccdd/data',
      payloadText: JSON.stringify({ temperature: 25, linkquality: 180 }),
      receivedAtIso: '2026-01-01T00:01:00Z',
    })!;
    expect(second.nextState.devices).toHaveLength(1);
    expect(second.nextState.devices[0]).toMatchObject({
      id: created.id, name: 'My renamed sensor', category: 'meters',
      isFavorite: false, roomId: 'room-custom', wattage: undefined,
    });

    const tombstone = deviceRemovalKey(second.nextState.devices[0]!);
    const removed = {
      ...second.nextState,
      devices: [],
      removedDeviceKeys: [tombstone],
    };
    const afterTelemetry = ingestMqttPacketIntoState(removed, {
      coreId: 'core-1', topic: 'home/0xaabbccdd/data',
      payloadText: JSON.stringify({ temperature: 26 }),
      receivedAtIso: '2026-01-01T00:02:00Z',
    });
    expect(afterTelemetry).toBeNull();
    expect(removed.devices).toEqual([]);
    expect(removed.removedDeviceKeys).toContain(tombstone);
  });

  it('renders measured zero power distinctly from missing observation', async () => {
    const zero = ingestMqttPacketIntoState(emptyState(), {
      coreId: 'core-1', topic: 'gw/shelly/data',
      payloadText: JSON.stringify({ total_act_power: 0 }),
      receivedAtIso: '2026-01-01T00:00:00Z',
    })!;
    expect(zero.nextState.devices[0]?.wattage).toBe(0);
    expect(zero.nextState.devices[0]?.signalStrength).toBeUndefined();
  });

  it('preserves existing stable device IDs when MQTT telemetry arrives on their topic', async () => {
    const provisionedId = 'dev-core-1-12345678-1234-1234-1234-123456789abc';
    const state = {
      ...emptyState(),
      devices: [{
        id: provisionedId, name: 'My Shelly', roomId: '', category: 'meters' as const,
        protocol: 'mqtt' as const, isOn: false, isFavorite: false, online: false,
        signalStrength: undefined, lastSeen: '', mqttTopic: 'gw/shelly/data',
        coreId: 'core-1', coreManaged: true,
      }],
    };
    const after = ingestMqttPacketIntoState(state, {
      coreId: 'core-1', topic: 'gw/shelly/data',
      payloadText: JSON.stringify({ total_act_power: 42.5 }),
      receivedAtIso: '2026-01-01T00:00:00Z',
    })!;
    const existing = after.nextState.devices.find((d) => d.id === provisionedId);
    expect(existing).toMatchObject({ id: provisionedId, name: 'My Shelly' });
    expect(after.nextState.devices.some((d) => d.id === `core-1-${provisionedId}`)).toBe(false);
  });
});
