import { describe, expect, it, vi } from 'vitest';
import type { AppState, AutomationRule } from '@ruangkit/contracts';
import { evaluateObservationRules, executeAutomationActions } from '../../../src/features/automations/AutomationEvaluator.ts';
import { executeActionList, type AutomationExecutionContext } from '../../../src/domain/automationExecutor.ts';
import { fullAutomationState } from '../../fixtures/automationFixtures.ts';

const TRACE = '00-11111111111111111111111111111111-2222222222222222-01';

const RULE: AutomationRule = {
  id: 'auto-temp', name: 'Cool the living room', enabled: true, icon: 'thermometer',
  trigger: { type: 'virtualPin', sourceId: 'mcu-esp', sourceLabel: 'ESP32 V1', property: 'V1', pin: 'V1', operator: '>', threshold: 30 },
  action: { type: 'device', targetId: 'dev-dual', targetLabel: 'Dual Relay', capabilityId: 'power', endpoint: '1', value: true },
  actions: [
    { type: 'device', targetId: 'dev-dual', targetLabel: 'Dual Relay', capabilityId: 'power', endpoint: '1', value: true },
    { type: 'virtualPin', targetId: 'mcu-esp', targetLabel: 'ESP32 V1', capabilityId: 'D1', pin: 'D1', value: true },
  ],
};

function makeCore() {
  return {
    id: 'core-a',
    sendDeviceCommand: vi.fn(async () => ({ id: 'cmd_1', status: 'accepted' })),
    sendZigbeeCommand: vi.fn(async () => {}),
    publishMqtt: vi.fn(async () => {}),
    tuyaIrRequest: vi.fn(async () => ({ status: 200, data: {} })),
  };
}

function makeDeps(core: ReturnType<typeof makeCore>) {
  const fired = new Map<string, number>();
  const lastObservation = new Map<string, number>();
  const context: AutomationExecutionContext = {
    getOwnedCoreClient: () => core as never,
    requireCoreClient: () => core as never,
    verifyIrSavedCode: async () => ({}),
    runScene: async (state) => ({ state, submitted: 0, skipped: 1, failed: 0, unknown: 0, details: [] }),
  };
  return {
    core,
    context,
    fired,
    deps: {
      allowAutomationRun: (_userId: string, ruleId: string) => {
        const now = Date.now();
        if (now - (fired.get(ruleId) ?? 0) < 30_000) return false;
        fired.set(ruleId, now);
        return true;
      },
      acceptFreshObservation: (key: string, iso: string) => {
        const ts = Date.parse(iso);
        if (!Number.isFinite(ts) || (lastObservation.get(key) ?? -Infinity) >= ts) return false;
        lastObservation.set(key, ts);
        return true;
      },
      context,
      executeActions: async (state: AppState, userId: string, rule: AutomationRule, traceparent: string, manual: boolean, ctx: AutomationExecutionContext) =>
        executeAutomationActions(state, userId, rule, traceparent, manual, ctx,
          (current, id, actions, trace, executionCtx) => executeActionList(current, id, actions, trace, executionCtx)),
    },
  };
}

const AT = (second: number) => `2026-01-01T00:00:${String(second).padStart(2, '0')}Z`;

function withPinValue(state: AppState, value: number | undefined): AppState {
  return {
    ...state,
    microcontrollers: state.microcontrollers.map((mcu) =>
      mcu.id === 'mcu-esp' ? {
        ...mcu,
        pins: mcu.pins.map((pin) => pin.pin === 'V1' ? { ...pin, value: value as number } : pin),
      } : mcu
    ),
  };
}

describe('features/automations/AutomationEvaluator - observation crossings and honest feedback', () => {
  it('establishes first-observation baseline, fires on false->true crossing, never repeats while true, re-arms on false', async () => {
    const { core, deps } = makeDeps(makeCore());
    const base = withPinValue({ ...fullAutomationState(), automations: [RULE] }, undefined);
    const cold = withPinValue(base, 31);
    const afterBaseline = await evaluateObservationRules(base, cold, 'u1', TRACE, deps, AT(1));
    expect(core.sendDeviceCommand).not.toHaveBeenCalled();
    expect(afterBaseline.automations[0]!.conditionMet).toBe(true);
    expect(afterBaseline.automations[0]!.lastRun).toBeUndefined();

    const reset = withPinValue(afterBaseline, 0);
    const afterFalse = await evaluateObservationRules(afterBaseline, reset, 'u1', TRACE, deps, AT(2));
    expect(afterFalse.automations[0]!.conditionMet).toBe(false);
    expect(core.sendDeviceCommand).not.toHaveBeenCalled();

    const hot = withPinValue(afterFalse, 31);
    const firedOnce = await evaluateObservationRules(afterFalse, hot, 'u1', TRACE, deps, AT(3));
    expect(core.sendDeviceCommand).toHaveBeenCalledTimes(1);
    expect(core.publishMqtt).toHaveBeenCalledTimes(1);
    expect(firedOnce.automations[0]!.lastResult).toBe('submitted');
    expect(firedOnce.automations[0]!.lastRun).toBeTruthy();
    expect(firedOnce.lastCommandFeedback?.action).toBe('automation:auto');
    expect(firedOnce.devices.find((d) => d.id === 'dev-dual')?.isOn).toBe(false);

    // Identical/replayed observation while true must not dispatch, even with cooldown expired in the future.
    const afterReplay = await evaluateObservationRules(firedOnce, firedOnce, 'u1', TRACE, deps, AT(3));
    expect(core.sendDeviceCommand).toHaveBeenCalledTimes(1);
    expect(afterReplay.automations[0]!.lastRun).toBe(firedOnce.automations[0]!.lastRun);

    const reArmed = await evaluateObservationRules(afterReplay, withPinValue(afterReplay, 10), 'u1', TRACE, deps, AT(4));
    expect(reArmed.automations[0]!.conditionMet).toBe(false);
    // Cooldown still active: crossing true does not dispatch again.
    const blockedByCooldown = await evaluateObservationRules(reArmed, withPinValue(reArmed, 31), 'u1', TRACE, deps, AT(5));
    expect(core.sendDeviceCommand).toHaveBeenCalledTimes(1);
    expect(blockedByCooldown.automations[0]!.lastRun).toBe(firedOnce.automations[0]!.lastRun);
  });

  it('ignores unknown sources and disabled rules without silent retargeting', async () => {
    const { core, deps } = makeDeps(makeCore());
    const base = { ...fullAutomationState(), automations: [{ ...RULE, enabled: false }] };
    const hot = withPinValue(base, 40);
    const after = await evaluateObservationRules(base, hot, 'u1', TRACE, deps, AT(1));
    expect(core.sendDeviceCommand).not.toHaveBeenCalled();
    expect(after.automations[0]!.lastRun).toBeUndefined();

    const stale = { ...base, automations: [{ ...RULE, trigger: { ...RULE.trigger, sourceId: 'core-b-mcu-esp' } }] };
    const afterStale = await evaluateObservationRules(stale, withPinValue(stale, 40), 'u1', TRACE, deps, AT(2));
    expect(core.sendDeviceCommand).not.toHaveBeenCalled();
    expect(afterStale.automations[0]!.lastRun).toBeUndefined();
  });

  it('labels explicit manual test differently from automatic evaluation and bypasses trigger condition', async () => {
    const { core, context } = makeDeps(makeCore());
    const state = { ...fullAutomationState(), automations: [RULE] };
    const result = await executeAutomationActions(state, 'u1', RULE, TRACE, true, context,
      (current, id, actions, trace, ctx) => executeActionList(current, id, actions, trace, ctx));
    expect(result.outcome.submitted).toBe(2);
    expect(result.state.lastCommandFeedback?.action).toBe('automation:test');
    expect(result.state.automations[0]!.conditionMet).toBeUndefined();
    expect(core.sendDeviceCommand).toHaveBeenCalledTimes(1);
    expect(core.publishMqtt).toHaveBeenCalledTimes(1);

    const broken = { ...RULE, action: { ...RULE.action, endpoint: 'removed' }, actions: undefined };
    const invalid = await executeAutomationActions(state, 'u1', broken, TRACE, true, context,
      (current, id, actions, trace, ctx) => executeActionList(current, id, actions, trace, ctx));
    expect(invalid.outcome.skipped).toBe(1);
    expect(invalid.state.automations[0]!.disabledReason).toMatch(/no longer available/);
    expect(core.sendDeviceCommand).toHaveBeenCalledTimes(1);
  });

  it('treats cached prior values as first-observation baseline and rejects stale/replayed ingress', async () => {
    const { core, deps } = makeDeps(makeCore());
    // Cached state already holds a true value, but this rule has no fresh observation baseline.
    const cached = withPinValue({ ...fullAutomationState(), automations: [{ ...RULE, conditionMet: undefined }] }, 40);
    const firstFresh = withPinValue(cached, 35);
    const afterFirst = await evaluateObservationRules(cached, firstFresh, 'u1', TRACE, deps, AT(1));
    expect(core.sendDeviceCommand).not.toHaveBeenCalled();
    expect(afterFirst.automations[0]!.conditionMet).toBe(true);

    // Stale ingress with an earlier timestamp cannot re-trigger after a false crossing.
    const falseReading = withPinValue(afterFirst, 0);
    const reArmed = await evaluateObservationRules(afterFirst, falseReading, 'u1', TRACE, deps, AT(2));
    expect(reArmed.automations[0]!.conditionMet).toBe(false);
    const stale = await evaluateObservationRules(reArmed, withPinValue(reArmed, 40), 'u1', TRACE, deps, AT(1));
    expect(stale.automations[0]!.conditionMet).toBe(false);
    expect(core.sendDeviceCommand).not.toHaveBeenCalled();

    const fresh = await evaluateObservationRules(reArmed, withPinValue(reArmed, 40), 'u1', TRACE, deps, AT(3));
    expect(fresh.automations[0]!.conditionMet).toBe(true);
    expect(core.sendDeviceCommand).toHaveBeenCalledTimes(1);
  });

  it('evaluates two distinct gang endpoints independently without aggregate crosstalk', async () => {
    const { core, deps } = makeDeps(makeCore());
    const gang1Rule: AutomationRule = {
      ...RULE, id: 'gang-1',
      trigger: { type: 'device', sourceId: 'dev-dual', sourceLabel: 'Dual Relay', property: 'power', endpoint: '1', operator: 'is', threshold: true },
      conditionMet: false,
    };
    const gang2Rule: AutomationRule = {
      ...RULE, id: 'gang-2',
      trigger: { type: 'device', sourceId: 'dev-dual', sourceLabel: 'Dual Relay', property: 'power', endpoint: '2', operator: 'is', threshold: true },
      conditionMet: true,
    };
    const base: AppState = {
      ...fullAutomationState(), automations: [gang1Rule, gang2Rule],
    };
    const gang1Only = {
      ...base,
      devices: base.devices.map((d) => d.id === 'dev-dual' ? { ...d, metrics: { ...d.metrics, switch_1: true, switch_2: true } } : d),
    };
    const after = await evaluateObservationRules(base, gang1Only, 'u1', TRACE, deps, AT(1));
    expect(after.automations.find((r) => r.id === 'gang-1')?.lastResult).toBe('submitted');
    expect(after.automations.find((r) => r.id === 'gang-2')?.lastResult).toBeUndefined();
    // Gang 1 used endpoint '1', never the aggregate device power or gang 2 binding.
    expect(core.sendDeviceCommand).toHaveBeenCalledWith('d_dual00000000000000000001', 'power', true, TRACE, '1');
  });

  it('reports ambiguous timeout submissions as unknown without retry or failed label', async () => {
    const core = makeCore();
    core.sendDeviceCommand.mockResolvedValueOnce({ id: 'cmd_1', status: 'timeout' });
    core.publishMqtt.mockRejectedValueOnce(new Error('socket closed before ack'));
    const { context } = makeDeps(core);
    const state = { ...fullAutomationState(), automations: [RULE] };
    const result = await executeAutomationActions(state, 'u1', RULE, TRACE, true, context,
      (current, id, actions, trace, ctx) => executeActionList(current, id, actions, trace, ctx));
    expect(result.outcome.submitted).toBe(0);
    expect(result.outcome.failed).toBe(0);
    expect(result.outcome.unknown).toBe(2);
    expect(result.state.lastCommandFeedback).toMatchObject({ submitted: 0, failed: 0, unknown: 2 });
    expect(result.state.automations[0]!.lastResult).toBe('unknown');
    expect(result.state.automations[0]!.lastRun).toBeUndefined();
    expect(core.sendDeviceCommand).toHaveBeenCalledTimes(1);
    expect(core.publishMqtt).toHaveBeenCalledTimes(1);
  });
});
