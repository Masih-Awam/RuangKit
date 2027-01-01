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

function withUserMutation(uc: ReturnType<typeof setupWorkspace>['uc'], userId: string, op: () => Promise<void>): Promise<void> {
  return (uc as unknown as { runtime: { withUserMutation(id: string, fn: () => Promise<void>): Promise<void> } })
    .runtime.withUserMutation(userId, op);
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
    await wsRepo.set('u1', {
      ...await uc.getOrCreateWorkspace('u1'), ...fullAutomationState(),
      microcontrollers: [], automations: [stateA, stateB],
    });

    const packet = (power: number, at: string) => ({
      topic: 'gw/shelly/data', payloadText: JSON.stringify({ total_act_power: power }), receivedAtIso: at,
    });
    // First fresh observation for core-a establishes baseline true without dispatch; core-b stays undefined.
    await uc.handleIncomingMqttPacket('core-a', packet(35, '2026-01-01T00:00:05Z'));
    const afterA = (await wsRepo.get('u1'))!;
    expect(afterA.automations.find((r) => r.id === 'rule-a')?.conditionMet).toBe(true);
    expect(afterA.automations.find((r) => r.id === 'rule-b')?.conditionMet).toBeUndefined();
    expect(coreA.sendDeviceCommand).not.toHaveBeenCalled();

    // An earlier timestamp on an unrelated Core must still establish its own baseline.
    await uc.handleIncomingMqttPacket('core-b', packet(35, '2026-01-01T00:00:01Z'));
    const afterB = (await wsRepo.get('u1'))!;
    expect(afterB.automations.find((r) => r.id === 'rule-b')?.conditionMet).toBe(true);
    expect(coreA.sendDeviceCommand).not.toHaveBeenCalled();

    // False -> true crossing on core-a fires once; core-b is untouched.
    await uc.handleIncomingMqttPacket('core-a', packet(0, '2026-01-01T00:00:06Z'));
    await uc.handleIncomingMqttPacket('core-a', packet(35, '2026-01-01T00:00:07Z'));
    expect(coreA.sendDeviceCommand).toHaveBeenCalledTimes(1);
    expect(coreA.sendDeviceCommand).toHaveBeenCalledWith('d_dual00000000000000000001', 'power', true, expect.any(String), '1');
    expect((await wsRepo.get('u1'))?.automations.find((r) => r.id === 'rule-b')?.lastRun).toBeUndefined();
    db.close();
  });

  it('processes a cloud batch in ingress order so baseline then crossing fires once', async () => {
    const core = makeMockCoreClient('core-a', 'core_one');
    const { uc, wsRepo, db } = setupWorkspace([core]);
    const zbRule = rule({
      trigger: { type: 'device', sourceId: 'dev-zb-dual', sourceLabel: 'Zigbee Dual', property: 'power', endpoint: 'l1', operator: 'is', threshold: true },
    });
    await wsRepo.set('u1', {
      ...await uc.getOrCreateWorkspace('u1'), ...fullAutomationState(), automations: [zbRule],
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
    expect((await wsRepo.get('u1'))?.automations[0]?.conditionMet).toBe(true);
    expect((await wsRepo.get('u1'))?.automations[0]?.lastResult).toBe('submitted');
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
    await wsRepo.set('u1', {
      ...await uc.getOrCreateWorkspace('u1'),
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
    await vi.waitFor(async () => expect((await wsRepo.get('u1'))?.automations[0]?.conditionMet).toBe(true));
    expect(core.sendDeviceCommand).not.toHaveBeenCalled();

    // OFF -> ON native string crossing normalizes to boolean false -> true and fires once.
    await uc.handleCoreZigbeeData('core-a', {
      coreId: 'core-a', ieeeAddress: '0x0011223344556677', friendlyName: 'Zigbee Dual',
      online: true, metrics: { state_l1: 'OFF', state_l2: 'OFF' }, receivedAtIso: '2026-01-01T00:00:02Z',
    });
    await vi.waitFor(async () => expect((await wsRepo.get('u1'))?.automations[0]?.conditionMet).toBe(false));
    await uc.handleCoreZigbeeData('core-a', {
      coreId: 'core-a', ieeeAddress: '0x0011223344556677', friendlyName: 'Zigbee Dual',
      online: true, metrics: { state_l1: 'ON', state_l2: 'OFF' }, receivedAtIso: '2026-01-01T00:00:03Z',
    });
    await vi.waitFor(async () => expect(core.sendDeviceCommand).toHaveBeenCalledTimes(1));
    expect(core.sendDeviceCommand).toHaveBeenCalledWith('d_dual00000000000000000001', 'power', true, expect.any(String), '1');
    db.close();
  });

  it('isolates two sources on the same Core so unrelated A never fences or baselines cached B', async () => {
    const core = makeMockCoreClient('core-a', 'core_one');
    const { uc, wsRepo, db } = setupWorkspace([core]);
    const base = fullAutomationState();
    const ruleB = rule({
      id: 'rule-zb-b',
      trigger: { type: 'device', sourceId: 'dev-zb-dual', sourceLabel: 'Zigbee Dual', property: 'power', endpoint: 'l1', operator: 'is', threshold: true },
      conditionMet: undefined,
    });
    await wsRepo.set('u1', {
      ...await uc.getOrCreateWorkspace('u1'),
      ...base,
      devices: base.devices.map((d) => d.id === 'dev-zb-dual'
        ? { ...d, metrics: { ...d.metrics, state_l1: 'ON', state_l2: 'OFF' } }
        : d),
      automations: [ruleB],
    });

    // Unrelated MQTT source on the SAME Core arrives at a later timestamp: B must remain undefined.
    await uc.handleIncomingMqttPacket('core-a', {
      topic: 'gw/shelly/data',
      payloadText: JSON.stringify({ total_act_power: 120 }),
      receivedAtIso: '2026-01-01T00:00:10Z',
    });
    expect((await wsRepo.get('u1'))?.automations[0]?.conditionMet).toBeUndefined();
    expect(core.sendDeviceCommand).not.toHaveBeenCalled();

    // Cached B arrives with an earlier timestamp than A: still accepted as B's first fresh baseline.
    uc.handleCoreZigbeeData('core-a', {
      coreId: 'core-a', ieeeAddress: '0x0011223344556677', friendlyName: 'Zigbee Dual',
      online: true, metrics: { state_l1: 'ON', state_l2: 'OFF' }, receivedAtIso: '2026-01-01T00:00:05Z',
    });
    await vi.waitFor(async () => expect((await wsRepo.get('u1'))?.automations[0]?.conditionMet).toBe(true));
    expect(core.sendDeviceCommand).not.toHaveBeenCalled();
    db.close();
  });

  it('serializes concurrent Zigbee events behind a busy mutation and preserves Tuya command journal', async () => {
    const core = makeMockCoreClient('core-a', 'core_one');
    const { uc, wsRepo, db } = setupWorkspace([core]);
    const zbRule = rule({
      id: 'rule-concurrent',
      trigger: { type: 'device', sourceId: 'dev-zb-dual', sourceLabel: 'Zigbee Dual', property: 'power', endpoint: 'l1', operator: 'is', threshold: true },
      conditionMet: undefined,
    });
    await wsRepo.set('u1', {
      ...await uc.getOrCreateWorkspace('u1'),
      ...fullAutomationState(),
      automations: [zbRule],
    });

    let releaseBusy!: () => void;
    const busy = new Promise<void>((resolve) => { releaseBusy = resolve; });
    const busyPromise = withUserMutation(uc, 'u1', () => busy);

    // Fire two Zigbee events back-to-back without awaiting while the mutation queue is busy.
    uc.handleCoreZigbeeData('core-a', {
      coreId: 'core-a', ieeeAddress: '0x0011223344556677', friendlyName: 'Zigbee Dual',
      online: true, metrics: { state_l1: 'OFF', state_l2: 'OFF' }, receivedAtIso: '2026-01-01T00:00:01Z',
    });
    uc.handleCoreZigbeeData('core-a', {
      coreId: 'core-a', ieeeAddress: '0x0011223344556677', friendlyName: 'Zigbee Dual',
      online: true, metrics: { state_l1: 'ON', state_l2: 'OFF' }, receivedAtIso: '2026-01-01T00:00:02Z',
    });

    releaseBusy();
    await busyPromise;
    await vi.waitFor(async () => expect(core.sendDeviceCommand).toHaveBeenCalledTimes(1));
    const finalState = (await wsRepo.get('u1'))!;
    expect(finalState.automations[0]?.conditionMet).toBe(true);
    expect(finalState.automations[0]?.lastResult).toBe('submitted');
    // Tuya command journal on target device must survive automatic dispatch.
    expect(finalState.devices.find((d) => d.id === 'dev-dual')?.tuyaCommand)
      .toMatchObject({ capability: 'power', desiredValue: true, status: 'accepted' });
    db.close();
  });

  it('orders rule disable before queued observation so stale rule never executes', async () => {
    const core = makeMockCoreClient('core-a', 'core_one');
    const { uc, wsRepo, db } = setupWorkspace([core]);
    const zbRule = rule({
      id: 'rule-disable-race',
      trigger: { type: 'device', sourceId: 'dev-zb-dual', sourceLabel: 'Zigbee Dual', property: 'power', endpoint: 'l1', operator: 'is', threshold: true },
      conditionMet: false,
    });
    await wsRepo.set('u1', {
      ...await uc.getOrCreateWorkspace('u1'),
      ...fullAutomationState(),
      automations: [zbRule],
    });

    const disablePromise = withUserMutation(uc, 'u1', async () => {
      const current = (await wsRepo.get('u1'))!;
      await wsRepo.set('u1', {
        ...current,
        automations: current.automations.map((r) => r.id === 'rule-disable-race' ? { ...r, enabled: false } : r),
      });
    });
    uc.handleCoreZigbeeData('core-a', {
      coreId: 'core-a', ieeeAddress: '0x0011223344556677', friendlyName: 'Zigbee Dual',
      online: true, metrics: { state_l1: 'ON', state_l2: 'OFF' }, receivedAtIso: '2026-01-01T00:00:02Z',
    });
    await disablePromise;
    await withUserMutation(uc, 'u1', async () => {});
    expect(core.sendDeviceCommand).not.toHaveBeenCalled();
    expect((await wsRepo.get('u1'))?.automations[0]?.enabled).toBe(false);
    db.close();
  });

  it('isolates individual pins on the same MCU during partial MQTT updates', async () => {
    const core = makeMockCoreClient('core-a', 'core_one');
    const { uc, wsRepo, db } = setupWorkspace([core]);
    const ruleW = rule({
      id: 'rule-w',
      trigger: { type: 'virtualPin', sourceId: 'core-a-mcu-shelly', sourceLabel: 'Shelly', property: 'W', pin: 'W', operator: '>', threshold: 30 },
    });
    const ruleV = rule({
      id: 'rule-v',
      trigger: { type: 'virtualPin', sourceId: 'core-a-mcu-shelly', sourceLabel: 'Shelly', property: 'V', pin: 'V', operator: '>', threshold: 200 },
    });
    await wsRepo.set('u1', {
      ...await uc.getOrCreateWorkspace('u1'), ...fullAutomationState(),
      microcontrollers: [], automations: [ruleW, ruleV],
    });

    // Partial packet only carries total_act_power (W); V must stay undefined and unfenced.
    await uc.handleIncomingMqttPacket('core-a', {
      topic: 'gw/shelly/data',
      payloadText: JSON.stringify({ total_act_power: 120 }),
      receivedAtIso: '2026-01-01T00:00:10Z',
    });
    expect((await wsRepo.get('u1'))?.automations.find((r) => r.id === 'rule-w')?.conditionMet).toBe(true);
    expect((await wsRepo.get('u1'))?.automations.find((r) => r.id === 'rule-v')?.conditionMet).toBeUndefined();

    // Earlier timestamp for Voltage_A (V) is still accepted for V's first baseline.
    await uc.handleIncomingMqttPacket('core-a', {
      topic: 'gw/shelly/data',
      payloadText: JSON.stringify({ Voltage_A: 230 }),
      receivedAtIso: '2026-01-01T00:00:05Z',
    });
    expect((await wsRepo.get('u1'))?.automations.find((r) => r.id === 'rule-v')?.conditionMet).toBe(true);
    expect(core.sendDeviceCommand).not.toHaveBeenCalled();
    db.close();
  });

  it('evaluates only fresh observed fields in snapshots and skips cached-only fields', async () => {
    const core = makeMockCoreClient('core-a', 'core_one');
    const { uc, wsRepo, db } = setupWorkspace([core]);
    const base = fullAutomationState();
    const ruleL1 = rule({
      id: 'rule-l1',
      trigger: { type: 'device', sourceId: 'dev-zb-dual', sourceLabel: 'Zigbee Dual', property: 'power', endpoint: 'l1', operator: 'is', threshold: true },
    });
    const ruleL2 = rule({
      id: 'rule-l2',
      trigger: { type: 'device', sourceId: 'dev-zb-dual', sourceLabel: 'Zigbee Dual', property: 'power', endpoint: 'l2', operator: 'is', threshold: true },
    });
    await wsRepo.set('u1', {
      ...await uc.getOrCreateWorkspace('u1'),
      ...base,
      devices: base.devices.map((d) => d.id === 'dev-zb-dual'
        ? { ...d, metrics: { ...d.metrics, state_l1: 'ON', state_l2: 'ON' } }
        : d),
      automations: [ruleL1, ruleL2],
    });

    // Snapshot only reports state_l1; cached state_l2 must remain undefined and unfenced.
    uc.handleCoreSnapshot('core-a', {
      version: '1.3.0', uptimeSec: 1, tuyaLocalOnline: 0, discoveredLan: [],
      tuyaDevices: [], tuyaCloudDevices: [], logs: [],
      zigbeeOnline: true, zigbeePermitJoinSeconds: 0,
      zigbeeDevices: [{
        coreId: 'core-a', ieeeAddress: '0x0011223344556677', friendlyName: 'Zigbee Dual',
        online: true, metrics: { state_l1: 'ON' }, receivedAtIso: '2026-01-01T00:00:10Z',
      }],
    });
    await vi.waitFor(async () => expect((await wsRepo.get('u1'))?.automations.find((r) => r.id === 'rule-l1')?.conditionMet).toBe(true));
    expect((await wsRepo.get('u1'))?.automations.find((r) => r.id === 'rule-l2')?.conditionMet).toBeUndefined();
    expect(core.sendDeviceCommand).not.toHaveBeenCalled();
    db.close();
  });
});
