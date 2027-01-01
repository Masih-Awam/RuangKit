import { describe, it, expect } from 'vitest';
import { createInitialAppState } from '../../../src/domain/workspaceFactory.ts';
import { applyCoreZigbeeDataToState } from '../../../src/features/telemetry/zigbeeMapper.ts';
import { deviceRemovalKey, deviceSupportsLevel, deviceSupportsPower } from '@ruangkit/contracts';
import { resolveLevelCommand, resolvePowerCommand } from '../../../src/domain/deviceCommandValidation.ts';
import { makeMockCoreClient, setupWorkspace } from '../../helpers/workspaceUseCases.ts';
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
  it('creates distinct IDs for identical IEEE address on two Cores with independent telemetry and removal', async () => {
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

  it('preserves legacy unbound IDs on deterministic first adoption without cross-Core adoption', async () => {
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

  it('keeps observed power/signal undefined when unobserved and preserves measured zero', async () => {
    const noPower = applyCoreZigbeeDataToState(emptyState(), event('core-a', { metrics: { state: 'ON', linkquality: 180 } })).nextState;
    expect(noPower.devices[0]?.wattage).toBeUndefined();
    expect(noPower.devices[0]?.signalStrength).toBe(-40);
    const zeroPower = applyCoreZigbeeDataToState(emptyState(), event('core-a', { metrics: { state: 'ON', power: 0 } })).nextState;
    expect(zeroPower.devices[0]?.wattage).toBe(0);
    // Legacy name-derived commandTopic does not authorize power/level.
    expect(zeroPower.devices[0]?.capabilities).toBeUndefined();
    expect(zeroPower.devices[0]?.commandTopic).toBe('zigbee2mqtt/Hall Lamp/set');
  });

  it('authorizes Zigbee actuators only from verified Core capabilities, not metrics or category', () => {
    const metricsOnly = applyCoreZigbeeDataToState(
      emptyState(),
      event('core-a', { metrics: { state: 'ON', brightness: 200 }, friendlyName: 'Bulb' })
    ).nextState.devices[0]!;
    expect(metricsOnly.category).toBe('lighting');
    expect(deviceSupportsPower(metricsOnly)).toBe(false);
    expect(deviceSupportsLevel(metricsOnly)).toBe(false);

    const catalog = [
      { id: 'power', kind: 'property', access: 'read_write', valueType: 'boolean', mapping: { property: 'state' } },
      { id: 'brightness', kind: 'property', access: 'read_write', valueType: 'number', min: 0, max: 100, step: 1, mapping: { property: 'brightness' } },
    ];
    const actuator = applyCoreZigbeeDataToState(
      emptyState(),
      event('core-a', { metrics: { state: 'ON', brightness: 200 }, capabilities: catalog })
    ).nextState.devices[0]!;
    expect(actuator.capabilities).toEqual(catalog);
    expect(deviceSupportsPower(actuator)).toBe(true);
    expect(deviceSupportsLevel(actuator)).toBe(true);
    expect(resolvePowerCommand(actuator)).toMatchObject({ kind: 'zigbee', target: '0xaabbccdd' });
    expect(resolveLevelCommand(actuator, 60)).toMatchObject({ kind: 'zigbee', payload: { brightness: 60 } });
  });

  it('carries Core snapshot exposes mapping end-to-end into Zigbee brightness commands (0..100% -> 0..254)', async () => {
    const core = makeMockCoreClient('core-1');
    const ctx = setupWorkspace([core]);
    ctx.uc.getOrCreateWorkspace('u1');
    await ctx.uc.getOrCreateWorkspace('u1');
    await ctx.uc.handleCoreSnapshot('core-1', {
      version: '1.3.0', uptimeSec: 1, tuyaLocalOnline: 0, discoveredLan: [],
      tuyaDevices: [], tuyaCloudDevices: [], logs: [],
      zigbeeOnline: true, zigbeePermitJoinSeconds: 0,
      zigbeeDevices: [{
        coreId: 'core-1', ieeeAddress: '0xaabbccdd', friendlyName: 'Bulb', online: true,
        receivedAtIso: '2026-01-01T00:00:00Z', metrics: { state: 'ON', brightness: 127 },
        capabilities: [
          { id: 'power', access: 'read_write', valueType: 'boolean', endpoint: '1', mapping: { property: 'state' } },
          {
            id: 'brightness', access: 'read_write', valueType: 'number', min: 0, max: 100, step: 1,
            mapping: { property: 'brightness', conversion: 'percent', deviceMin: 0, deviceMax: 254 },
          },
        ],
      }],
    });
    const device = (await ctx.uc.getOrCreateWorkspace('u1')).devices.find((d) => d.ieeeAddress === '0xaabbccdd')!;
    expect(device.capabilities?.[0]?.endpoint).toBe('1');
    expect(device.capabilities?.[1]?.mapping).toMatchObject({ conversion: 'percent', deviceMin: 0, deviceMax: 254 });
    await ctx.uc.executeCommand('u1', 'device:level', { deviceId: device.id, level: 50 });
    expect(core.sendZigbeeCommand).toHaveBeenCalledWith('0xaabbccdd', { brightness: 127 }, expect.any(String));
    ctx.db.close();
  });

  it('dispatches endpoint-specific Core exposes to the verified native Z2M property', async () => {
    const core = makeMockCoreClient('core-1');
    const ctx = setupWorkspace([core]);
    const base = await ctx.uc.getOrCreateWorkspace('u1');
    await ctx.wsRepo.set('u1', {
      ...base,
      devices: [{
        id: 'core-zb-core-1-0x1234', name: 'Dual Relay L1', roomId: '', category: 'lighting',
        protocol: 'zigbee2mqtt', isOn: true, isFavorite: false, online: true,
        signalStrength: -50, lastSeen: '2026-01-01T00:00:00Z', ieeeAddress: '0x1234',
        coreId: 'core-1', coreManaged: true,
        capabilities: [
          { id: 'power', access: 'read_write', valueType: 'boolean', endpoint: 'l1', mapping: { property: 'state_l1', onValue: 'ON', offValue: 'OFF' } },
          { id: 'brightness', access: 'read_write', valueType: 'number', min: 0, max: 100, endpoint: 'l1', mapping: { property: 'brightness_l1', conversion: 'percent', deviceMin: 0, deviceMax: 254 } },
        ],
      }],
    });
    await ctx.uc.executeCommand('u1', 'device:toggle', { deviceId: 'core-zb-core-1-0x1234' });
    await ctx.uc.executeCommand('u1', 'device:level', { deviceId: 'core-zb-core-1-0x1234', level: 50 });
    expect(core.sendZigbeeCommand).toHaveBeenNthCalledWith(1, '0x1234', { state_l1: 'OFF' }, expect.any(String));
    expect(core.sendZigbeeCommand).toHaveBeenNthCalledWith(2, '0x1234', { brightness_l1: 127 }, expect.any(String));
    ctx.db.close();
  });
});
