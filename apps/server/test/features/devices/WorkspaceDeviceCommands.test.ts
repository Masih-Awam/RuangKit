import { describe, it, expect, vi, afterEach } from 'vitest';
import { setupWorkspace } from '../../helpers/workspaceUseCases.ts';
import { deviceRemovalKey } from '@ruangkit/contracts';
import type { Device } from '@ruangkit/contracts';

const ROOMS = [
  { id: 'room-1', homeId: 'home-main', name: 'Living', floor: 'F1', targetTemp: 24, icon: 'sofa' as const, mapX: 10, mapY: 10 },
  { id: 'room-2', homeId: 'home-main', name: 'Bedroom', floor: 'F1', targetTemp: 22, icon: 'bed' as const, mapX: 20, mapY: 20 },
];

function makeDevice(id: string, name: string, roomId = 'room-1'): Device {
  return {
    id, name, roomId, category: 'lighting', protocol: 'mqtt',
    isOn: false, isFavorite: true, online: true, signalStrength: -50,
    lastSeen: '2026-01-01T00:00:00.000Z', mqttTopic: `home/${id}/data`,
    commandTopic: `home/${id}/set`, commandMapping: { power: 'state' },
    coreId: 'core-1', coreManaged: true,
  };
}

describe('server/devices/WorkspaceDeviceCommands - edit, removal references, and group room validation', () => {
  afterEach(() => vi.restoreAllMocks());

  it('edits name/room without changing identity, topics or references and rejects invalid room or room-scoped group conflict', async () => {
    const core = { ...makeDevice('d-1', 'Hall Lamp') };
    const other = makeDevice('d-2', 'Bed Lamp');
    const core2 = { ...makeDevice('d-3', 'Kitchen Lamp', 'room-2') };
    const ctx = setupWorkspace();
    const base = await ctx.uc.getOrCreateWorkspace('u1');
    await ctx.wsRepo.set('u1', {
      ...base,
      rooms: ROOMS,
      devices: [core, other, core2],
      deviceGroups: [
        { id: 'grp-room1', name: 'Room 1 Lights', roomId: 'room-1', deviceIds: ['d-1', 'd-2'], icon: 'lightbulb' },
        { id: 'grp-all', name: 'All Lights', roomId: 'all', deviceIds: ['d-1', 'd-3'], icon: 'lightbulb' },
      ],
      scenes: [{ id: 'scene-1', name: 'Night', accent: 'blue', icon: 'moon', actions: [
        { targetType: 'device', targetId: 'd-1', value: true },
      ] }],
      automations: [{
        id: 'auto-1', name: 'Rule', enabled: true, icon: 'zap',
        trigger: { type: 'virtualPin', sourceId: 'mcu', sourceLabel: 'mcu', threshold: 1 },
        action: { type: 'device', targetId: 'd-1', targetLabel: 'Hall Lamp', value: true },
      }],
    });

    const renamed = await ctx.uc.executeCommand('u1', 'device:update', { deviceId: 'd-1', name: 'New Lamp Name' });
    const afterRename = renamed.devices.find((d) => d.id === 'd-1')!;
    expect(afterRename.name).toBe('New Lamp Name');
    expect(afterRename.mqttTopic).toBe(core.mqttTopic);
    expect(afterRename.commandTopic).toBe(core.commandTopic);
    expect(afterRename.coreId).toBe('core-1');
    // Rename survives Core sync/telemetry without changing ID.
    await ctx.uc.handleCoreSnapshot('core-1', {
      version: '1.3.0', uptimeSec: 1, tuyaLocalOnline: 0, discoveredLan: [], tuyaDevices: [],
      zigbeeOnline: true, zigbeePermitJoinSeconds: 0, zigbeeDevices: [], logs: [],
    });
    expect((await ctx.uc.getOrCreateWorkspace('u1')).devices.find((d) => d.id === 'd-1')?.name).toBe('New Lamp Name');

    await expect(ctx.uc.executeCommand('u1', 'device:update', { deviceId: 'd-1', name: 'X' })).rejects.toThrow(/min 2/);
    await expect(ctx.uc.executeCommand('u1', 'device:update', { deviceId: 'd-1', roomId: 'room-bogus' })).rejects.toThrow(/Invalid room/);
    await expect(ctx.uc.executeCommand('u1', 'device:update', { deviceId: 'd-1', roomId: 'room-2' }))
      .rejects.toMatchObject({ detail: 'Room change would invalidate group scope.', fieldErrors: { roomId: /Remove the device from the room-scoped group first/ } });
    expect((await ctx.uc.getOrCreateWorkspace('u1')).devices.find((d) => d.id === 'd-1')?.roomId).toBe('room-1');

    // All-room group permits the room change and leaves group/scene/automation references intact.
    const moved = await ctx.uc.executeCommand('u1', 'device:update', { deviceId: 'd-3', name: 'Moved Lamp', roomId: 'room-1' });
    expect(moved.devices.find((d) => d.id === 'd-3')?.roomId).toBe('room-1');
    expect(moved.deviceGroups.find((g) => g.id === 'grp-all')?.deviceIds).toContain('d-3');
    expect(moved.scenes[0]?.actions).toHaveLength(1);
    expect(moved.automations[0]?.enabled).toBe(true);
    ctx.db.close();
  });

  it('rejects group creation with out-of-room, unknown and duplicate members', async () => {
    const ctx = setupWorkspace();
    const base = await ctx.uc.getOrCreateWorkspace('u1');
    await ctx.wsRepo.set('u1', {
      ...base, rooms: ROOMS,
      devices: [makeDevice('d-1', 'A', 'room-1'), makeDevice('d-2', 'B', 'room-2')],
    });
    await expect(ctx.uc.executeCommand('u1', 'group:add', { name: 'Mixed', roomId: 'room-1', deviceIds: ['d-1', 'd-2'] }))
      .rejects.toThrow(/outside selected room/);
    await expect(ctx.uc.executeCommand('u1', 'group:add', { name: 'Unknown', roomId: 'room-1', deviceIds: ['d-missing'] }))
      .rejects.toThrow(/Invalid group member/);
    await expect(ctx.uc.executeCommand('u1', 'group:add', { name: 'Dup', roomId: 'room-1', deviceIds: ['d-1', 'd-1'] }))
      .rejects.toThrow(/Duplicate group member/);
    const created = await ctx.uc.executeCommand('u1', 'group:add', { name: 'Valid', roomId: 'room-1', deviceIds: ['d-1'] });
    expect(created.deviceGroups).toHaveLength(1);
    expect(created.deviceGroups[0]?.deviceIds).toEqual(['d-1']);
    ctx.db.close();
  });

  it('disables stale automation triggers/actions and removes scene/group refs on removal while preserving history and unrelated refs', async () => {
    const d1 = makeDevice('d-1', 'Removed Lamp');
    const d2 = makeDevice('d-2', 'Kept Lamp');
    const ctx = setupWorkspace();
    const base = await ctx.uc.getOrCreateWorkspace('u1');
    const history = [{
      id: 'log-hist', timestamp: '2026-01-01T00:00:00Z', deviceOrPlace: 'Removed Lamp',
      roomName: 'Living', source: 'Core', sourceDetail: 'dp1:true', statusLabel: 'On', badgeTone: 'green' as const,
    }];
    await ctx.wsRepo.set('u1', {
      ...base,
      devices: [d1, d2],
      deviceGroups: [{ id: 'grp-1', name: 'Group', roomId: 'all', deviceIds: ['d-1', 'd-2'], icon: 'lightbulb' }],
      scenes: [{ id: 'scene-1', name: 'Scene', accent: 'blue', icon: 'sun', actions: [
        { targetType: 'device', targetId: 'd-1', value: true },
        { targetType: 'device', targetId: 'd-2', value: true },
      ] }],
      automations: [
        {
          id: 'auto-action', name: 'Action on d1', enabled: true, icon: 'zap',
          trigger: { type: 'virtualPin', sourceId: 'mcu', sourceLabel: 'mcu', threshold: 1 },
          action: { type: 'device', targetId: 'd-1', targetLabel: 'Removed Lamp', value: true },
        },
        {
          id: 'auto-trigger', name: 'Trigger from d1', enabled: true, icon: 'zap',
          trigger: { type: 'device', sourceId: 'd-1', sourceLabel: 'Removed Lamp', threshold: 1 },
          action: { type: 'device', targetId: 'd-2', targetLabel: 'Kept Lamp', value: true },
        },
      ],
      microcontrollers: [{
        id: 'mcu-1', name: 'PLC', boardModel: 'PLC Node', roomId: 'room-1', firmware: 'MQTT',
        ipAddress: '10.0.0.2', macAddress: 'PLC', authToken: 'x', online: false,
        rssi: -50, uptime: 'offline', freeHeapKb: 64, mapX: 10, mapY: 10, pins: [],
      }],
      widgets: [
        { id: 'wgt-1', title: 'Power', type: 'value', mcuId: 'mcu-1', virtualPin: 'P1', roomId: 'room-1', accent: 'blue' },
        { id: 'wgt-orphan', title: 'Orphan', type: 'value', mcuId: 'mcu-gone', virtualPin: 'P9', roomId: 'room-1', accent: 'blue' },
      ],
      activityLogs: history,
    });

    const after = await ctx.uc.executeCommand('u1', 'device:delete', { deviceId: 'd-1' });
    expect(after.devices.map((d) => d.id)).toEqual(['d-2']);
    expect(after.removedDeviceKeys).toContain(deviceRemovalKey(d1));
    expect(after.deviceGroups[0]?.deviceIds).toEqual(['d-2']);
    expect(after.scenes[0]?.actions).toEqual([{ targetType: 'device', targetId: 'd-2', value: true }]);
    expect(after.automations.find((a) => a.id === 'auto-action')?.enabled).toBe(false);
    expect(after.automations.find((a) => a.id === 'auto-trigger')?.enabled).toBe(false);
    expect(after.widgets.map((w) => w.id)).toEqual(['wgt-1']);
    expect(after.activityLogs.some((l) => l.id === 'log-hist')).toBe(true);
    ctx.db.close();
  });
});
