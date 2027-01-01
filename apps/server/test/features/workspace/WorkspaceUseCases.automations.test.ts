import { describe, expect, it, vi } from 'vitest';
import { setupWorkspace, makeMockCoreClient } from '../../helpers/workspaceUseCases.ts';
import { fullAutomationState, irBlasterDevice } from '../../fixtures/automationFixtures.ts';

describe('features/workspace/WorkspaceUseCases - automation wiring, concurrency and IR', () => {
  it('supports update commands, preserves ID and rejects invalid edits without changing stored rules', async () => {
    const core = makeMockCoreClient('core-a', 'core_one');
    vi.mocked(core.tuyaIrRequest).mockImplementation(async (method: string, path: string) => {
      if (method === 'GET' && path.includes('/remotes?')) return { status: 200, data: { remotes: [{ id: 'irr_tv0001', deviceId: 'local-ir', name: 'Living TV' }] } };
      if (method === 'GET' && path.includes('/codes')) return { status: 200, data: { codes: [{ id: 'irc_hdmi01', remoteId: 'irr_tv0001', commandName: 'HDMI 1' }] } };
      return { status: 202, data: { status: 'accepted' } };
    });
    const { uc, wsRepo, db } = setupWorkspace([core]);
    const base = { ...uc.getOrCreateWorkspace('u1'), ...fullAutomationState(), devices: [irBlasterDevice()] };
    wsRepo.set('u1', base);

    const ruleInput = {
      name: 'Cool living room', enabled: true, icon: 'thermometer',
      trigger: { type: 'virtualPin', sourceId: 'mcu-esp', sourceLabel: 'ESP32 V1', property: 'V1', pin: 'V1', operator: '>', threshold: 30 },
      action: { type: 'ir', targetId: 'dev-ir', targetLabel: 'Living IR Blaster', remoteId: 'irr_tv0001', codeId: 'irc_hdmi01', value: 'press' },
    };
    const added = await uc.executeCommand('u1', 'automation:add', ruleInput);
    const id = added.automations[0]!.id;
    const updated = await uc.executeCommand('u1', 'automation:update', {
      ...ruleInput, ruleId: id, name: 'Cool room v2',
    });
    expect(updated.automations[0]).toMatchObject({ id, name: 'Cool room v2' });
    await expect(uc.executeCommand('u1', 'automation:update', {
      ...ruleInput, ruleId: id, action: { ...ruleInput.action, codeId: 'irc_deleted' },
    })).rejects.toThrow();
    expect((await wsRepo.get('u1'))?.automations[0]?.name).toBe('Cool room v2');
    db.close();
  });

  it('runs server-side authorized IR send from automation:test without browser calls or observed-state changes', async () => {
    const core = makeMockCoreClient('core-a', 'core_one');
    vi.mocked(core.tuyaIrRequest).mockImplementation(async (method: string, path: string) => {
      if (method === 'GET' && path.includes('/remotes?')) {
        return { status: 200, data: { remotes: [{ id: 'irr_tv0001', deviceId: 'local-ir', name: 'Living TV' }] } };
      }
      if (method === 'GET' && path.includes('/codes')) {
        return { status: 200, data: { codes: [{ id: 'irc_hdmi01', remoteId: 'irr_tv0001', commandName: 'HDMI 1' }] } };
      }
      return { status: 202, data: { id: 'cmd_ir', status: 'accepted' } };
    });
    const { uc, wsRepo, db } = setupWorkspace([core]);
    const ir = irBlasterDevice();
    await wsRepo.set('u1', {
      ...(await uc.getOrCreateWorkspace('u1')), ...fullAutomationState(),
      devices: [...fullAutomationState().devices, ir]
    });
    const created = await uc.executeCommand('u1', 'automation:add', {
      name: 'TV HDMI', enabled: true,
      trigger: { type: 'device', sourceId: 'dev-dual', sourceLabel: 'Dual Relay', property: 'power', endpoint: '1', operator: 'is', threshold: false },
      action: { type: 'ir', targetId: ir.id, targetLabel: ir.name, remoteId: 'irr_tv0001', codeId: 'irc_hdmi01', value: 'press' },
    });
    const state = await uc.executeCommand('u1', 'automation:test', { ruleId: created.automations[0]!.id });
    expect(state.lastCommandFeedback).toMatchObject({ action: 'automation:test', submitted: 1 });
    expect(core.tuyaIrRequest).toHaveBeenCalledWith(
      'POST', '/api/v1/tuya/local/ir/codes/irc_hdmi01/send',
      { value: 'press', requestId: expect.stringMatching(/^ir_/) }, expect.any(String)
    );
    expect((await wsRepo.get('u1'))?.devices.find((d) => d.id === ir.id)?.isOn).toBe(false);
    db.close();
  });

  it('rejects definitions bound to a Core the user no longer owns', async () => {
    const core = makeMockCoreClient('core-a', 'core_one');
    const { uc, wsRepo, db } = setupWorkspace([core]);
    const base = fullAutomationState();
    wsRepo.set('u1', {
      ...uc.getOrCreateWorkspace('u1'), ...base,
      devices: base.devices.map((d) => d.id === 'dev-dual'
        ? { ...d, coreId: 'core-foreign', tuyaCanonicalCoreId: 'core-foreign' } : d),
    });
    await expect(uc.executeCommand('u1', 'automation:add', {
      name: 'Foreign Core',
      trigger: { type: 'virtualPin', sourceId: 'mcu-esp', sourceLabel: 'ESP32 V1', property: 'V1', pin: 'V1', operator: '>', threshold: 30 },
      action: { type: 'device', targetId: 'dev-dual', targetLabel: 'Dual Relay', capabilityId: 'power', endpoint: '1', value: true },
    })).rejects.toThrow(/function or endpoint|Core node not found/);
    db.close();
  });

  it('does not duplicate dispatch on concurrent ingress or cached state render/reconnect', async () => {
    const core = makeMockCoreClient('core-a', 'core_one');
    const { uc, wsRepo, db } = setupWorkspace([core]);
    const base = fullAutomationState();
    wsRepo.set('u1', {
      ...uc.getOrCreateWorkspace('u1'), ...base,
      automations: [{
        id: 'auto-1', name: 'High Temp', enabled: true, icon: 'thermometer',
        trigger: { type: 'virtualPin', sourceId: 'core-a-mcu-shelly', sourceLabel: 'Shelly', property: 'W', pin: 'W', operator: '>', threshold: 30 },
        conditionMet: false,
        action: { type: 'device', targetId: 'dev-dual', targetLabel: 'Dual Relay', capabilityId: 'power', endpoint: '1', value: true },
      }],
    });
    const baseline = {
      coreId: 'core-a', topic: 'gw/shelly/data',
      payloadText: JSON.stringify({ total_act_power: 0 }),
      receivedAtIso: '2025-12-31T23:59:59Z',
    };
    await uc.handleIncomingMqttPacket('core-a', baseline);
    const packet = {
      coreId: 'core-a', topic: 'gw/shelly/data',
      payloadText: JSON.stringify({ total_act_power: 35 }),
      receivedAtIso: '2026-01-01T00:00:00Z',
    };
    await Promise.all([
      uc.handleIncomingMqttPacket('core-a', packet),
      uc.handleIncomingMqttPacket('core-a', packet),
      uc.handleIncomingMqttPacket('core-a', packet),
    ]);
    expect(core.sendDeviceCommand).toHaveBeenCalledTimes(1);
    expect((await wsRepo.get('u1'))?.automations[0]?.lastResult).toBe('submitted');
    const sendCount = vi.mocked(core.sendDeviceCommand).mock.calls.length;
    await uc.getOrCreateWorkspace('u1');
    await uc.getOrCreateWorkspace('u1');
    expect(core.sendDeviceCommand).toHaveBeenCalledTimes(sendCount);
    db.close();
  });
});
