import { describe, it, expect, vi, afterEach } from 'vitest';
import { makeMockCoreClient, setupWorkspace } from '../../helpers/workspaceUseCases.ts';
import { deviceSupportsLevel, deviceSupportsPower } from '@ruangkit/contracts';
import { resolveLevelCommand, resolvePowerCommand } from '../../../src/domain/deviceCommandValidation.ts';

describe('server/devices/WorkspaceDeviceIoCommands - stable provision identity and observed metrics', () => {
  afterEach(() => vi.restoreAllMocks());

  it('keeps one ID and user metadata across repeated import and rename, and separates configured wattage from observation', async () => {
    const ctx = setupWorkspace();
    const base = await ctx.uc.getOrCreateWorkspace('u1');
    const roomId = base.rooms[0]?.id ?? '';
    const first = await ctx.uc.executeCommand('u1', 'device:provision', {
      name: 'Desk Lamp', roomId, protocol: 'mqtt',
      mqttTopic: 'home/desk/data', commandTopic: 'home/desk/set', powerContract: 'state', wattage: 18,
    });
    const created = first.devices.find((d) => d.mqttTopic === 'home/desk/data')!;
    expect(created.online).toBe(false);
    expect(created.lastSeen).toBe('');
    expect(created.wattage).toBeUndefined();
    expect(created.signalStrength).toBeUndefined();
    expect(created.configuredWattage).toBe(18);

    await ctx.uc.executeCommand('u1', 'device:update', { deviceId: created.id, name: 'My Desk Lamp', roomId });
    await ctx.uc.executeCommand('u1', 'device:favorite', { deviceId: created.id });
    const starred = (await ctx.uc.getOrCreateWorkspace('u1')).devices.find((d) => d.id === created.id)!;
    expect(starred.isFavorite).toBe(false);

    const again = await ctx.uc.executeCommand('u1', 'device:provision', {
      name: 'Different Name', roomId, protocol: 'mqtt',
      mqttTopic: 'home/desk/data', commandTopic: 'home/desk/set',
    });
    expect(again.devices.filter((d) => d.mqttTopic === 'home/desk/data')).toHaveLength(1);
    expect(again.devices.find((d) => d.id === created.id)).toMatchObject({
      name: 'My Desk Lamp', isFavorite: false, roomId, configuredWattage: 18,
    });

    // Incompatible config on the same binding is rejected rather than silently duplicated.
    await expect(ctx.uc.executeCommand('u1', 'device:provision', {
      name: 'Conflict Lamp', roomId, protocol: 'mqtt',
      mqttTopic: 'home/desk/data', commandTopic: 'home/desk/other-set',
    })).rejects.toThrow(/incompatible configuration/);
    ctx.db.close();
  });

  it('rejects invalid protocol, category, room and reserved topics; does not invent writable mapping for name-only sensor', async () => {
    const ctx = setupWorkspace();
    const base = await ctx.uc.getOrCreateWorkspace('u1');
    const roomId = 'room-test-1';
    await ctx.wsRepo.set('u1', {
      ...base,
      rooms: [{ id: roomId, homeId: 'home-main', name: 'Living', floor: 'F1', targetTemp: 24, icon: 'sofa', mapX: 10, mapY: 10 }],
    });
    await expect(ctx.uc.executeCommand('u1', 'device:provision', { name: 'Bad Proto', protocol: 'invalid', roomId })).rejects.toThrow(/Invalid protocol/);
    await expect(ctx.uc.executeCommand('u1', 'device:provision', { name: 'Bad Cat', category: 'invalid', roomId })).rejects.toThrow(/Invalid device category/);
    await expect(ctx.uc.executeCommand('u1', 'device:provision', { name: 'Bad Room', roomId: 'room-nonexistent' })).rejects.toThrow(/Invalid room/);
    await expect(ctx.uc.executeCommand('u1', 'device:provision', { name: 'Bad Topic', roomId, mqttTopic: 'home/#' })).rejects.toThrow(/Invalid MQTT topic/);
    await expect(ctx.uc.executeCommand('u1', 'device:provision', { name: 'Tuya Guess', protocol: 'tuya_local', roomId })).rejects.toThrow(/Unsupported provisioning route/);

    const sensor = await ctx.uc.executeCommand('u1', 'device:provision', {
      name: 'Room Sensor', roomId, category: 'sensors', protocol: 'mqtt', mqttTopic: 'home/sensor/data',
    });
    const device = sensor.devices.find((d) => d.name === 'Room Sensor')!;
    expect(device.commandMapping).toBeUndefined();
    await expect(ctx.uc.executeCommand('u1', 'device:toggle', { deviceId: device.id })).rejects.toThrow(/does not support remote switching/);
    ctx.db.close();
  });

  it('never adds a default power mapping: level-only and commandTopic-only provisions match actual resolver and UI predicates', async () => {
    const core = makeMockCoreClient();
    const ctx = setupWorkspace([core]);
    const base = await ctx.uc.getOrCreateWorkspace('u1');
    const roomId = 'room-test-1';
    await ctx.wsRepo.set('u1', {
      ...base,
      rooms: [{ id: roomId, homeId: 'home-main', name: 'Living', floor: 'F1', targetTemp: 24, icon: 'sofa', mapX: 10, mapY: 10 }],
    });
    const state = await ctx.uc.executeCommand('u1', 'device:provision', {
      name: 'Level Only Dimmer', roomId, protocol: 'mqtt', category: 'lighting',
      mqttTopic: 'home/dimmer/data', commandTopic: 'home/dimmer/cmd',
      commandMapping: { level: 'brightness' },
    });
    const levelOnly = state.devices.find((d) => d.name === 'Level Only Dimmer')!;
    expect(levelOnly.commandMapping).toEqual({ level: 'brightness' });
    expect(deviceSupportsLevel(levelOnly)).toBe(true);
    expect(deviceSupportsPower(levelOnly)).toBe(false);
    expect(() => resolvePowerCommand(levelOnly)).toThrow(/does not support remote switching/);
    expect(resolveLevelCommand(levelOnly, 75)).toMatchObject({ topic: 'home/dimmer/cmd', payload: { brightness: 75 } });
    await expect(ctx.uc.executeCommand('u1', 'device:toggle', { deviceId: levelOnly.id })).rejects.toThrow(/does not support remote switching/);
    await ctx.uc.executeCommand('u1', 'device:level', { deviceId: levelOnly.id, level: 75 });
    expect(core.publishMqtt).toHaveBeenCalledWith('home/dimmer/cmd', { brightness: 75 }, expect.any(String));

    const topicOnly = await ctx.uc.executeCommand('u1', 'device:provision', {
      name: 'Command Topic Sensor', roomId, protocol: 'mqtt', category: 'sensors',
      mqttTopic: 'home/sensor/data', commandTopic: 'home/sensor/cmd',
    });
    const readOnly = topicOnly.devices.find((d) => d.name === 'Command Topic Sensor')!;
    expect(readOnly.commandMapping).toBeUndefined();
    expect(deviceSupportsPower(readOnly)).toBe(false);
    expect(deviceSupportsLevel(readOnly)).toBe(false);
    expect(() => resolvePowerCommand(readOnly)).toThrow(/does not support remote switching/);
    expect(() => resolveLevelCommand(readOnly, 50)).toThrow(/does not support level control/);
    ctx.db.close();
  });

  it('honors explicit selection of both power and level controls through both actual resolver paths', async () => {
    const core = makeMockCoreClient();
    const ctx = setupWorkspace([core]);
    const base = await ctx.uc.getOrCreateWorkspace('u1');
    const roomId = 'room-test-1';
    await ctx.wsRepo.set('u1', {
      ...base,
      rooms: [{ id: roomId, homeId: 'home-main', name: 'Living', floor: 'F1', targetTemp: 24, icon: 'sofa', mapX: 10, mapY: 10 }],
    });
    const state = await ctx.uc.executeCommand('u1', 'device:provision', {
      name: 'Dual Dimmer', roomId, protocol: 'mqtt', category: 'lighting',
      mqttTopic: 'home/dual/data', commandTopic: 'home/dual/cmd',
      powerContract: 'state', commandMapping: { level: 'brightness' },
    });
    const dual = state.devices.find((d) => d.name === 'Dual Dimmer')!;
    expect(dual.commandMapping).toEqual({ power: 'state', level: 'brightness' });
    expect(resolvePowerCommand(dual)).toMatchObject({ topic: 'home/dual/cmd', key: 'state' });
    expect(resolveLevelCommand(dual, 40)).toMatchObject({ topic: 'home/dual/cmd', payload: { brightness: 40 } });
    await ctx.uc.executeCommand('u1', 'device:toggle', { deviceId: dual.id });
    await ctx.uc.executeCommand('u1', 'device:level', { deviceId: dual.id, level: 40 });
    expect(core.publishMqtt).toHaveBeenNthCalledWith(1, 'home/dual/cmd', { state: true }, expect.any(String));
    expect(core.publishMqtt).toHaveBeenNthCalledWith(2, 'home/dual/cmd', { brightness: 40 }, expect.any(String));
    ctx.db.close();
  });
});
