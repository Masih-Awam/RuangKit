import { describe, expect, it, vi } from 'vitest';
import { setupWorkspace, makeMockCoreClient } from '../../helpers/workspaceUseCases.ts';
import { fullAutomationState } from '../../fixtures/automationFixtures.ts';
import type { AutomationRule } from '@ruangkit/contracts';

const ACTION = {
  type: 'device' as const, targetId: 'dev-dual', targetLabel: 'Dual Relay',
  capabilityId: 'power', endpoint: '1', value: true,
};

function rule(overrides: Partial<AutomationRule>): AutomationRule {
  return {
    id: 'auto-obs', name: 'Observation rule', enabled: true, icon: 'zap',
    trigger: { type: 'device', sourceId: 'dev-dual', sourceLabel: 'Dual Relay', property: 'power', endpoint: '1', operator: 'is', threshold: true },
    action: ACTION, actions: [ACTION],
    ...overrides,
  };
}

describe('WorkspaceUseCases - exact observation ingress paths', () => {
  it('keeps cached baseline undefined on unrelated Core/source ingress and never fences other Cores', async () => {
    const coreA = makeMockCoreClient('core-a', 'core_one');
    const coreB = makeMockCoreClient('core-b', 'core_two');
    const { uc, wsRepo, db } = setupWorkspace([coreA, coreB]);
    const stateA = rule({
      id: 'rule-a',
      trigger: { type: 'virtualPin', sourceId: 'core-a-mcu-shelly', sourceLabel: 'Shelly A', property: 'W', pin: 'W', operator: '>', threshold: 30 },
    });
    const stateB = rule({
      id: 'rule-b',
      trigger: { type: 'virtualPin', sourceId: 'core-b-mcu-shelly', sourceLabel: 'Shelly B', property: 'W', pin: 'W', operator: '>', threshold: 30 },
    });
    wsRepo.set('u1', {
      ...uc.getOrCreateWorkspace('u1'), ...fullAutomationState(),
      microcontrollers: [], automations: [stateA, stateB],
    });

    const packet = (power: number, at: string) => ({
      topic: 'gw/shelly/data', payloadText: JSON.stringify({ total_act_power: power }), receivedAtIso: at,
    });
    // First fresh observation for core-a establishes baseline true without dispatch; core-b stays undefined.
    await uc.handleIncomingMqttPacket('core-a', packet(35, '2026-01-01T00:00:05Z'));
    const afterA = wsRepo.get('u1')!;
    expect(afterA.automations.find((r) => r.id === 'rule-a')?.conditionMet).toBe(true);
    expect(afterA.automations.find((r) => r.id === 'rule-b')?.conditionMet).toBeUndefined();
    expect(coreA.sendDeviceCommand).not.toHaveBeenCalled();

    // An earlier timestamp on an unrelated Core must still establish its own baseline.
    await uc.handleIncomingMqttPacket('core-b', packet(35, '2026-01-01T00:00:01Z'));
    const afterB = wsRepo.get('u1')!;
    expect(afterB.automations.find((r) => r.id === 'rule-b')?.conditionMet).toBe(true);
    expect(coreA.sendDeviceCommand).not.toHaveBeenCalled();

    // False -> true crossing on core-a fires once; core-b is untouched.
    await uc.handleIncomingMqttPacket('core-a', packet(0, '2026-01-01T00:00:06Z'));
    await uc.handleIncomingMqttPacket('core-a', packet(35, '2026-01-01T00:00:07Z'));
    expect(coreA.sendDeviceCommand).toHaveBeenCalledTimes(1);
    expect(coreA.sendDeviceCommand).toHaveBeenCalledWith('d_dual00000000000000000001', 'power', true, expect.any(String), '1');
    expect(wsRepo.get('u1')?.automations.find((r) => r.id === 'rule-b')?.lastRun).toBeUndefined();
    db.close();
  });

  it('processes a cloud batch in ingress order so baseline then crossing fires once', async () => {
    const core = makeMockCoreClient('core-a', 'core_one');
    const { uc, wsRepo, db } = setupWorkspace([core]);
    const zbRule = rule({
      trigger: { type: 'device', sourceId: 'dev-zb-dual', sourceLabel: 'Zigbee Dual', property: 'power', endpoint: 'l1', operator: 'is', threshold: true },
    });
    wsRepo.set('u1', {
      ...uc.getOrCreateWorkspace('u1'), ...fullAutomationState(), automations: [zbRule],
    });
    const zigbeePacket = (state: string, at: string) => ({
      kind: 'zigbee' as const, ieeeAddress: '0x0011223344556677', friendlyName: 'Zigbee Dual',
      online: true, metrics: { state_l1: state, state_l2: 'OFF' }, receivedAtIso: at,
    });
    await uc.handleCloudTelemetryBatch('core_one', {
      coreKey: 'core_one', sentAtIso: '2026-01-01T00:00:01Z',
      packets: [
        zigbeePacket('OFF', '2026-01-01T00:00:01Z'),
        zigbeePacket('ON', '2026-01-01T00:00:02Z'),
      ],
    });
    expect(core.sendDeviceCommand).toHaveBeenCalledTimes(1);
    expect(wsRepo.get('u1')?.automations[0]?.conditionMet).toBe(true);
    expect(wsRepo.get('u1')?.automations[0]?.lastResult).toBe('submitted');
    db.close();
  });

  it('never dispatches on cached startup state and normalizes real Core-derived ON/OFF native metrics', async () => {
    const core = makeMockCoreClient('core-a', 'core_one');
    const { uc, wsRepo, db } = setupWorkspace([core]);
    const base = fullAutomationState();
    const zb = base.devices.find((d) => d.id === 'dev-zb-dual')!;
    const actualMapping = (zb.capabilities ?? []).map((c) => c.id === 'power'
      ? { ...c, mapping: c.endpoint === 'l1'
        ? { property: 'state_l1', onValue: 'ON', offValue: 'OFF' }
        : { property: 'state_l2', onValue: 'ON', offValue: 'OFF' } }
      : c);
    const zbRule = rule({
      trigger: { type: 'device', sourceId: 'dev-zb-dual', sourceLabel: 'Zigbee Dual', property: 'power', endpoint: 'l1', operator: 'is', threshold: true },
      conditionMet: undefined,
    });
    wsRepo.set('u1', {
      ...uc.getOrCreateWorkspace('u1'),
      ...base,
      devices: base.devices.map((d) => d.id === 'dev-zb-dual'
        ? { ...d, capabilities: actualMapping, metrics: { ...d.metrics, state_l1: 'ON', state_l2: 'OFF' } }
        : d),
      automations: [zbRule],
    });

    // Cached startup truth plus a fresh identical ON observation: baseline true, no surprise actuation.
    await uc.handleCoreZigbeeData('core-a', {
      coreId: 'core-a', ieeeAddress: '0x0011223344556677', friendlyName: 'Zigbee Dual',
      online: true, metrics: { state_l1: 'ON', state_l2: 'OFF' }, receivedAtIso: '2026-01-01T00:00:01Z',
    });
    await vi.waitFor(() => expect(wsRepo.get('u1')?.automations[0]?.conditionMet).toBe(true));
    expect(core.sendDeviceCommand).not.toHaveBeenCalled();

    // OFF -> ON native string crossing normalizes to boolean false -> true and fires once.
    await uc.handleCoreZigbeeData('core-a', {
      coreId: 'core-a', ieeeAddress: '0x0011223344556677', friendlyName: 'Zigbee Dual',
      online: true, metrics: { state_l1: 'OFF', state_l2: 'OFF' }, receivedAtIso: '2026-01-01T00:00:02Z',
    });
    await vi.waitFor(() => expect(wsRepo.get('u1')?.automations[0]?.conditionMet).toBe(false));
    await uc.handleCoreZigbeeData('core-a', {
      coreId: 'core-a', ieeeAddress: '0x0011223344556677', friendlyName: 'Zigbee Dual',
      online: true, metrics: { state_l1: 'ON', state_l2: 'OFF' }, receivedAtIso: '2026-01-01T00:00:03Z',
    });
    await vi.waitFor(() => expect(core.sendDeviceCommand).toHaveBeenCalledTimes(1));
    expect(core.sendDeviceCommand).toHaveBeenCalledWith('d_dual00000000000000000001', 'power', true, expect.any(String), '1');
    db.close();
  });
});
