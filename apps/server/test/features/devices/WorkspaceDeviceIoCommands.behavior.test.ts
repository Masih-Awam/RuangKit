import { describe, it, expect, vi, afterEach } from 'vitest';
import { makeMockCoreClient, setupWorkspace } from '../../helpers/workspaceUseCases.ts';
import { toggleWorkspaceDevice } from '../../../src/features/devices/WorkspaceDeviceIoCommands.ts';
import { deviceRemovalKey } from '@ruangkit/contracts';
import type { Device } from '@ruangkit/contracts';

function device(overrides: Partial<Device> = {}): Device {
  return {
    id: 'dev-test', name: 'Test Device', roomId: 'room-living', category: 'lighting',
    protocol: 'mqtt', isOn: false, isFavorite: false, online: true,
    signalStrength: -50, lastSeen: '2026-01-01T00:00:00.000Z',
    ...overrides,
  };
}

async function seed(stateWithDevices: Device[], coreId = 'core-1') {
  const core = makeMockCoreClient(coreId);
  const ctx = setupWorkspace([core]);
  const base = await ctx.uc.getOrCreateWorkspace('u1');
  await ctx.wsRepo.set('u1', {
    ...base,
    devices: stateWithDevices.map((d) => ({ ...d, coreId: d.coreId ?? coreId })),
  });
  return { ...ctx, core };
}

describe('server/devices/WorkspaceDeviceIoCommands - capability authorization and reported state', () => {
  afterEach(() => vi.restoreAllMocks());

  it('rejects writable temperature, read-only sensor, and explicit empty capabilities without dispatch', async () => {
    const tempOnly = device({ id: 'd-temp', name: 'Thermostat', category: 'climate', capabilities: [
      { id: 'temperature', access: 'read_write', valueType: 'number', min: 10, max: 30 },
    ] });
    const readOnly = device({ id: 'd-sensor', name: 'CO2 Sensor', category: 'sensors', commandTopic: 'sensor/set', capabilities: [
      { id: 'co2', access: 'read_only', valueType: 'number' },
    ] });
    const emptyCaps = device({ id: 'd-empty', name: 'Empty Caps', commandTopic: 'empty/set', capabilities: [], tuyaCapabilities: [
      { id: 'power', access: 'read_write', valueType: 'boolean' },
    ] });
    const { core, uc, db } = await seed([tempOnly, readOnly, emptyCaps]);
    for (const id of ['d-temp', 'd-sensor', 'd-empty']) {
      await expect(uc.executeCommand('u1', 'device:toggle', { deviceId: id })).rejects.toThrow(/does not support remote switching/);
      await expect(uc.executeCommand('u1', 'device:level', { deviceId: id, level: 50 })).rejects.toThrow(/does not support level control/);
    }
    expect(core.publishMqtt).not.toHaveBeenCalled();
    expect(core.sendZigbeeCommand).not.toHaveBeenCalled();
    expect(core.sendDeviceCommand).not.toHaveBeenCalled();
    db.close();
  });

  it('allows level-only devices to publish level while rejecting power', async () => {
    const dimmer = device({
      id: 'd-dimmer', name: 'Dimmer', commandTopic: 'home/dimmer/set',
      commandMapping: { level: 'brightness', levelScale: 254 },
    });
    const { core, uc, db } = await seed([dimmer]);
    await expect(uc.executeCommand('u1', 'device:toggle', { deviceId: 'd-dimmer' })).rejects.toThrow(/does not support remote switching/);
    expect(core.publishMqtt).not.toHaveBeenCalled();
    await uc.executeCommand('u1', 'device:level', { deviceId: 'd-dimmer', level: 50 });
    expect(core.publishMqtt).toHaveBeenCalledWith('home/dimmer/set', { brightness: 127 }, expect.any(String));
    const after = (await uc.getOrCreateWorkspace('u1')).devices.find((d) => d.id === 'd-dimmer')!;
    expect(after.isOn).toBe(false);
    expect(after.level).toBeUndefined();
    expect(after.lastSeen).toBe('2026-01-01T00:00:00.000Z');
    db.close();
  });

  it('rejects missing command path despite writable capability, invalid values/steps, and cross-Core targets', async () => {
    const noPath = device({ id: 'd-nopath', capabilities: [
      { id: 'power', access: 'read_write', valueType: 'boolean' },
      { id: 'brightness', access: 'read_write', valueType: 'number', min: 0, max: 100, step: 10 },
    ] });
    const stepped = device({ id: 'd-step', commandTopic: 'home/step/set', commandMapping: { level: 'brightness', step: 10 } });
    const { core, uc, db } = await seed([noPath, stepped]);
    await expect(uc.executeCommand('u1', 'device:toggle', { deviceId: 'd-nopath' })).rejects.toThrow(/command path/);
    await expect(uc.executeCommand('u1', 'device:level', { deviceId: 'd-nopath', level: 50 })).rejects.toThrow(/command path/);
    await expect(uc.executeCommand('u1', 'device:level', { deviceId: 'd-step', level: 25 })).rejects.toThrow(/step/);
    await expect(uc.executeCommand('u1', 'device:level', { deviceId: 'd-step', level: 'NaN' })).rejects.toThrow(/0\.\.100/);
    await expect(uc.executeCommand('u1', 'device:level', { deviceId: 'd-step', level: 101 })).rejects.toThrow(/0\.\.100/);
    expect(core.publishMqtt).not.toHaveBeenCalled();

    // Explicitly bound Core mismatch must never fall back to the active Core.
    const bound = device({ id: 'd-bound', coreId: 'core-2', commandTopic: 'home/bound/set', commandMapping: { power: 'state' } });
    await expect(toggleWorkspaceDevice(
      { ...await uc.getOrCreateWorkspace('u1'), devices: [bound] },
      'u1', 'd-bound', 'Test', '00-00000000000000000000000000000000-0000000000000000-00',
      {
        requireCoreClient: () => core,
        dispatchDeviceSwitch: async () => null,
        applyDevicePower: (s) => s,
      }
    )).rejects.toThrow(/different Core/);
    expect(core.publishMqtt).not.toHaveBeenCalled();
    db.close();
  });

  it('leaves reported state and timestamp unchanged on MQTT/Zigbee publish and rejected publish; telemetry changes them', async () => {
    const mqtt = device({ id: 'd-mqtt', isOn: false, commandTopic: 'home/lamp/set', commandMapping: { power: 'state' } });
    const zigbee = device({
      id: 'd-zb', name: 'Zigbee Lamp', protocol: 'zigbee2mqtt', isOn: false, ieeeAddress: '0x1234',
      capabilities: [{ id: 'power', access: 'read_write', valueType: 'boolean', mapping: { property: 'state' } }],
    });
    const core = makeMockCoreClient('core-1');
    const ctx = setupWorkspace([core]);
    const base = await ctx.uc.getOrCreateWorkspace('u1');
    await ctx.wsRepo.set('u1', { ...base, devices: [mqtt, zigbee] });

    await ctx.uc.executeCommand('u1', 'device:toggle', { deviceId: 'd-mqtt' });
    await ctx.uc.executeCommand('u1', 'device:toggle', { deviceId: 'd-zb' });
    expect(core.publishMqtt).toHaveBeenCalledWith('home/lamp/set', { state: true }, expect.any(String));
    expect(core.sendZigbeeCommand).toHaveBeenCalledWith('0x1234', { state: 'ON' }, expect.any(String));
    for (const id of ['d-mqtt', 'd-zb']) {
      const current = (await ctx.uc.getOrCreateWorkspace('u1')).devices.find((d) => d.id === id)!;
      expect(current.isOn).toBe(false);
      expect(current.lastSeen).toBe('2026-01-01T00:00:00.000Z');
    }

    vi.mocked(core.publishMqtt).mockRejectedValueOnce(new Error('broker refused'));
    await expect(ctx.uc.executeCommand('u1', 'device:toggle', { deviceId: 'd-mqtt' })).rejects.toThrow('broker refused');
    expect((await ctx.uc.getOrCreateWorkspace('u1')).devices.find((d) => d.id === 'd-mqtt')?.isOn).toBe(false);

    await ctx.uc.handleCoreSnapshot('core-1', {
      version: '1.3.0', uptimeSec: 1, tuyaLocalOnline: 0, discoveredLan: [], tuyaDevices: [],
      zigbeeOnline: true, zigbeePermitJoinSeconds: 0,
      zigbeeDevices: [{
        coreId: 'core-1', ieeeAddress: '0x1234', friendlyName: 'Zigbee Lamp', online: true,
        metrics: { state: 'ON' }, receivedAtIso: '2026-01-01T00:05:00.000Z',
      }],
      logs: [],
    });
    const afterTelemetry = (await ctx.uc.getOrCreateWorkspace('u1')).devices.find((d) => d.id === 'd-zb')!;
    expect(afterTelemetry.isOn).toBe(true);
    expect(afterTelemetry.lastSeen).toBe('2026-01-01T00:05:00.000Z');
    ctx.db.close();
  });

  it('reports accurate submitted/skipped/failed counts for mixed and all-failed groups and scenes without reported-state mutation', async () => {
    const ok = device({ id: 'd-ok', name: 'OK Lamp', commandTopic: 'home/ok/set', commandMapping: { power: 'state' } });
    const readOnly = device({ id: 'd-ro', name: 'Read-only Sensor', category: 'sensors', capabilities: [
      { id: 'temperature', access: 'read_only', valueType: 'number' },
    ] });
    const failing = device({ id: 'd-badcore', name: 'Failing Broker', commandTopic: 'home/bad/set', commandMapping: { power: 'state' } });
    const core = makeMockCoreClient('core-1');
    const ctx = setupWorkspace([core]);
    const base = await ctx.uc.getOrCreateWorkspace('u1');
    await ctx.wsRepo.set('u1', {
      ...base,
      devices: [ok, readOnly, failing],
      deviceGroups: [{ id: 'grp-mixed', name: 'Mixed', roomId: 'all', deviceIds: ['d-ok', 'd-ro', 'd-badcore', 'd-gone'], icon: 'lightbulb' }],
      scenes: [{ id: 'scene-mixed', name: 'Scene', accent: 'blue', icon: 'sun', actions: [
        { targetType: 'device', targetId: 'd-ok', value: true },
        { targetType: 'device', targetId: 'd-ro', value: true },
      ] }],
      automations: [{
        id: 'rule-ro', name: 'Rule RO', enabled: true, icon: 'zap',
        trigger: { type: 'virtualPin', sourceId: 'mcu', sourceLabel: 'mcu', threshold: 1 },
        action: { type: 'device', targetId: 'd-ro', targetLabel: 'Read-only Sensor', value: true },
      }],
    });

    vi.mocked(core.publishMqtt).mockImplementation(async (topic) => {
      if (topic === 'home/bad/set') throw new Error('publish refused');
    });
    let state = await ctx.uc.executeCommand('u1', 'group:toggle', { groupId: 'grp-mixed' });
    expect(state.lastCommandFeedback).toMatchObject({ action: 'group:toggle', submitted: 1, skipped: 2, failed: 1 });
    expect(state.activityLogs[0]?.statusLabel).toContain('Partial (1 sent, 2 skipped, 1 failed)');
    expect(state.devices.find((d) => d.id === 'd-ok')?.isOn).toBe(false);
    expect(core.publishMqtt).toHaveBeenCalledTimes(2);

    vi.mocked(core.publishMqtt).mockRejectedValue(new Error('publish refused'));
    state = await ctx.uc.executeCommand('u1', 'group:toggle', { groupId: 'grp-mixed' });
    expect(state.lastCommandFeedback).toMatchObject({ action: 'group:toggle', submitted: 0, skipped: 2, failed: 2 });
    expect(state.activityLogs[0]?.statusLabel).toBe('Failed');

    vi.mocked(core.publishMqtt).mockReset();
    state = await ctx.uc.executeCommand('u1', 'scene:run', { sceneId: 'scene-mixed' });
    expect(state.lastCommandFeedback).toMatchObject({ action: 'scene:run', submitted: 1, skipped: 1, failed: 0 });
    state = await ctx.uc.executeCommand('u1', 'automation:test', { ruleId: 'rule-ro' });
    expect(state.lastCommandFeedback).toMatchObject({ action: 'automation:test', submitted: 0, skipped: 1, failed: 0 });
    expect(core.publishMqtt).toHaveBeenCalledTimes(1);
    ctx.db.close();
  });

  it('preserves Tuya canonical routing and tombstone keys across deletion', async () => {
    const canonical = 'd_111111111111111111111111';
    const core = makeMockCoreClient('core-1');
    const ctx = setupWorkspace([core]);
    await ctx.uc.getOrCreateWorkspace('u1');
    await ctx.uc.handleCoreSnapshot('core-1', {
      version: '1.3.0', uptimeSec: 1, tuyaLocalOnline: 0, discoveredLan: [],
      tuyaDevices: [], zigbeeOnline: true, zigbeePermitJoinSeconds: 0,
      zigbeeDevices: [], logs: [],
      tuyaCloudDevices: [{
        id: 'cloud-native', name: 'Cloud Dimmer', category: 'dj', online: true, status: [{ code: 'switch_1', value: false }],
        canonicalDeviceId: canonical,
        capabilities: [
          { id: 'power', kind: 'property', access: 'read_write', valueType: 'boolean' },
          { id: 'brightness', kind: 'property', access: 'read_write', valueType: 'number', min: 0, max: 100 },
        ],
      }],
    });
    const cloudDev = (await ctx.uc.getOrCreateWorkspace('u1')).devices.find((d) => d.tuyaDeviceId === 'cloud-native')!;
    await ctx.uc.executeCommand('u1', 'device:toggle', { deviceId: cloudDev.id });
    await ctx.uc.executeCommand('u1', 'device:level', { deviceId: cloudDev.id, level: 45 });
    expect(core.sendDeviceCommand).toHaveBeenNthCalledWith(1, canonical, 'power', true, expect.any(String));
    expect(core.sendDeviceCommand).toHaveBeenNthCalledWith(2, canonical, 'brightness', 45, expect.any(String));
    expect((await ctx.uc.getOrCreateWorkspace('u1')).devices.find((d) => d.id === cloudDev.id)?.isOn).toBe(false);
    const deleted = await ctx.uc.executeCommand('u1', 'device:delete', { deviceId: cloudDev.id });
    expect(deleted.removedDeviceKeys).toContain(deviceRemovalKey(cloudDev));
    ctx.db.close();
  });
});
