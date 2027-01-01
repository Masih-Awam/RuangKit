import { describe, expect, it, vi } from 'vitest';
import type { AppState, AutomationRule } from '@ruangkit/contracts';
import { AutomationScheduler } from '../../../src/features/automations/AutomationScheduler.ts';
import { executeActionList, type AutomationExecutionContext } from '../../../src/domain/automationExecutor.ts';
import { executeAutomationActions } from '../../../src/features/automations/AutomationEvaluator.ts';
import { fullAutomationState } from '../../fixtures/automationFixtures.ts';

const TRACE = '00-11111111111111111111111111111111-2222222222222222-01';

function scheduleRule(overrides: Partial<AutomationRule> = {}): AutomationRule {
  return {
    id: 'auto-sched', name: 'Evening Lights', enabled: true, icon: 'sun',
    trigger: {
      type: 'schedule', sourceId: '', sourceLabel: '18:00', threshold: '',
      schedule: { time: '18:00', days: [0, 1, 2, 3, 4, 5, 6], timeZone: 'Asia/Jakarta' },
    },
    action: { type: 'device', targetId: 'dev-dual', targetLabel: 'Dual Relay', capabilityId: 'power', endpoint: '1', value: true },
    ...overrides,
  };
}

function makeHarness(initialState: AppState, now: Date, core: { sendDeviceCommand: ReturnType<typeof vi.fn> }) {
  let state = initialState;
  const context: AutomationExecutionContext = {
    getOwnedCoreClient: () => core as never,
    requireCoreClient: () => core as never,
    verifyIrSavedCode: async () => ({}),
    runScene: async (s) => ({ state: s, submitted: 0, skipped: 1, failed: 0, unknown: 0, details: [] }),
  };
  const scheduler = new AutomationScheduler({
    entries: async () => [{ userId: 'u1', state }],
    withUserMutation: (_userId, operation) => operation(),
    getState: async () => state,
    setState: async (_userId, next) => { state = next; },
    executeDueRule: async (current, userId, rule, traceparent) =>
      (await executeAutomationActions(current, userId, rule, traceparent, false, context,
        (s, id, actions, trace, ctx) => executeActionList(s, id, actions, trace, ctx))).state,
    now: () => now,
    intervalMs: 60_000,
  });
  return { scheduler, context, getState: () => state };
}

describe('features/automations/AutomationScheduler - timezone, at-most-once slots and DST', () => {
  it('uses the persisted IANA timezone independent of host and fires on selected weekdays', async () => {
    const core = { id: 'core-a', sendDeviceCommand: vi.fn(async () => ({ id: 'cmd_1', status: 'accepted' })) };
    // 2026-01-01T11:00:00Z is Thursday 18:00 in Asia/Jakarta (UTC+7).
    const { scheduler, getState } = makeHarness(
      { ...fullAutomationState(), automations: [scheduleRule({ trigger: { ...scheduleRule().trigger, schedule: { time: '18:00', days: [4], timeZone: 'Asia/Jakarta' } } })] },
      new Date('2026-01-01T11:00:00Z'), core
    );
    await scheduler.tick();
    expect(core.sendDeviceCommand).toHaveBeenCalledTimes(1);
    expect(getState().automations[0]!.lastScheduleSlot).toBe('2026-01-01T18:00');

    // Wrong weekday on another date: no dispatch.
    const wrongDay = makeHarness(
      { ...fullAutomationState(), automations: [scheduleRule({ trigger: { ...scheduleRule().trigger, schedule: { time: '18:00', days: [5], timeZone: 'Asia/Jakarta' } } })] },
      new Date('2026-01-01T11:00:00Z'), core
    );
    await wrongDay.scheduler.tick();
    expect(core.sendDeviceCommand).toHaveBeenCalledTimes(1);
  });

  it('claims the local slot before dispatch so repeated ticks and restarts never duplicate', async () => {
    const core = { id: 'core-a', sendDeviceCommand: vi.fn(async () => ({ id: 'cmd_1', status: 'accepted' })) };
    const initial = { ...fullAutomationState(), automations: [scheduleRule()] };
    const due = new Date('2026-01-01T11:00:00Z');
    const first = makeHarness(initial, due, core);
    await first.scheduler.tick();
    await first.scheduler.tick();
    // Simulated restart with persisted slot marker.
    const restarted = makeHarness(first.getState(), due, core);
    await restarted.scheduler.tick();
    expect(core.sendDeviceCommand).toHaveBeenCalledTimes(1);
    expect(restarted.getState().automations[0]!.lastResult).toBe('submitted');
    expect(restarted.getState().lastCommandFeedback?.action).toBe('automation:auto');
  });

  it('skips DST-forward nonexistent local slots and attempts repeated DST-backward slots at most once', async () => {
    const core = { id: 'core-a', sendDeviceCommand: vi.fn(async () => ({ id: 'cmd_1', status: 'accepted' })) };
    const dstRule = scheduleRule({
      trigger: {
        type: 'schedule', sourceId: '', sourceLabel: '02:30', threshold: '',
        schedule: { time: '02:30', days: [0, 1, 2, 3, 4, 5, 6], timeZone: 'America/New_York' },
      },
    });
    // 2026-03-08 02:30 local does not exist (spring forward 02:00 -> 03:00).
    const spring = makeHarness({ ...fullAutomationState(), automations: [dstRule] }, new Date('2026-03-08T07:30:00Z'), core);
    await spring.scheduler.tick();
    expect(core.sendDeviceCommand).not.toHaveBeenCalled();
    expect(spring.getState().automations[0]!.lastScheduleSlot).toBeUndefined();

    // 2026-11-01 01:30 local occurs twice (fall back). First occurrence 05:30Z.
    const fallRule = { ...dstRule, trigger: { ...dstRule.trigger, schedule: { time: '01:30', days: [0, 1, 2, 3, 4, 5, 6], timeZone: 'America/New_York' } } };
    const fall = makeHarness({ ...fullAutomationState(), automations: [fallRule] }, new Date('2026-11-01T05:30:00Z'), core);
    await fall.scheduler.tick();
    expect(core.sendDeviceCommand).toHaveBeenCalledTimes(1);
    const secondOccurrence = makeHarness(fall.getState(), new Date('2026-11-01T06:30:00Z'), core);
    await secondOccurrence.scheduler.tick();
    expect(core.sendDeviceCommand).toHaveBeenCalledTimes(1);
  });

  it('never replays missed windows, never runs disabled rules and reports offline targets honestly', async () => {
    const core = { id: 'core-a', sendDeviceCommand: vi.fn(async () => { throw new Error('core offline'); }) };
    const disabled = { ...scheduleRule(), enabled: false };
    const disabledHarness = makeHarness({ ...fullAutomationState(), automations: [disabled] }, new Date('2026-01-01T11:00:00Z'), core);
    await disabledHarness.scheduler.tick();
    expect(core.sendDeviceCommand).not.toHaveBeenCalled();

    const offline = makeHarness({ ...fullAutomationState(), automations: [scheduleRule()] }, new Date('2026-01-01T11:00:00Z'), core);
    await offline.scheduler.tick();
    expect(offline.getState().automations[0]!.lastResult).toBe('unknown');
    expect(offline.getState().automations[0]!.lastRun).toBeUndefined();
    expect(offline.getState().automations[0]!.lastScheduleSlot).toBe('2026-01-01T18:00');

    // Clock jumps past the slot: no catch-up burst.
    const missed = makeHarness(offline.getState(), new Date('2026-01-02T11:05:00Z'), core);
    await missed.scheduler.tick();
    expect(core.sendDeviceCommand).toHaveBeenCalledTimes(1);
  });

  it('runs overlapping interval ticks single-flight and never replays a delayed missed slot', async () => {
    const core = { id: 'core-a', sendDeviceCommand: vi.fn(async () => ({ id: 'cmd_1', status: 'accepted' })) };
    const rule = scheduleRule();
    const initial = { ...fullAutomationState(), automations: [rule] };
    let releaseSlow!: () => void;
    const slow = new Promise<void>((resolve) => { releaseSlow = resolve; });
    let calls = 0;
    let now = new Date('2026-01-01T11:00:00Z');
    const scheduler = new AutomationScheduler({
      entries: async () => [{ userId: 'u1', state: initial }],
      withUserMutation: (_userId, operation) => operation(),
      getState: async () => initial,
      setState: async () => {},
      executeDueRule: async (state) => {
        calls += 1;
        await slow;
        return state;
      },
      now: () => now,
      intervalMs: 60_000,
    });
    const first = scheduler.tick();
    const overlapping = scheduler.tick();
    const overlapping2 = scheduler.tick();
    await Promise.all([overlapping, overlapping2]);
    await new Promise((r) => setTimeout(r, 0));
    expect(calls).toBe(1);
    // Clock moved past the slot while the first tick was in flight: no missed-window replay.
    now = new Date('2026-01-01T11:10:00Z');
    releaseSlow();
    await first;
    expect(calls).toBe(1);
    await scheduler.tick();
    expect(calls).toBe(1);
  });

  it('isolates a failing workspace so other workspaces still dispatch and shutdown stops new sends', async () => {
    const core = { id: 'core-a', sendDeviceCommand: vi.fn(async (..._args: unknown[]) => ({ id: 'cmd_1', status: 'accepted' })) };
    const rule = scheduleRule();
    const okState = { ...fullAutomationState(), automations: [rule] };
    const failingState = { ...fullAutomationState(), automations: [{ ...rule, id: 'fail-rule' }] };
    const now = new Date('2026-01-01T11:00:00Z');
    const scheduler = new AutomationScheduler({
      entries: async () => [{ userId: 'u-bad', state: failingState }, { userId: 'u-ok', state: okState }],
      withUserMutation: (_userId, operation) => operation(),
      getState: async (userId) => userId === 'u-ok' ? okState : failingState,
      setState: async () => {},
      executeDueRule: async (state, userId) => {
        if (userId === 'u-bad') throw new Error('workspace failure');
        await core.sendDeviceCommand('d_dual00000000000000000001', 'power', true, '00-11111111111111111111111111111111-2222222222222222-01', '1');
        return state;
      },
      now: () => now,
      intervalMs: 60_000,
    });
    await expect(scheduler.tick()).resolves.toBeUndefined();
    expect(core.sendDeviceCommand).toHaveBeenCalledTimes(1);
    scheduler.stop();
    await scheduler.tick();
    expect(core.sendDeviceCommand).toHaveBeenCalledTimes(1);
  });

  it('prevents executeDueRule when durable slot claim setState rejects or is deferred', async () => {
    const core = { id: 'core-a', sendDeviceCommand: vi.fn(async () => ({ id: 'cmd_1', status: 'accepted' })) };
    const rule = scheduleRule();
    const state = { ...fullAutomationState(), automations: [rule] };
    const now = new Date('2026-01-01T11:00:00Z');
    let rejectClaim!: (err: Error) => void;
    const scheduler = new AutomationScheduler({
      entries: async () => [{ userId: 'u1', state }],
      withUserMutation: (_userId, operation) => operation(),
      getState: async () => state,
      setState: async () => new Promise((_resolve, reject) => { rejectClaim = reject; }),
      executeDueRule: async (s) => {
        await core.sendDeviceCommand();
        return s;
      },
      now: () => now,
      intervalMs: 60_000,
    });
    const tickPromise = scheduler.tick();
    await new Promise((r) => setTimeout(r, 10));
    expect(core.sendDeviceCommand).not.toHaveBeenCalled();
    rejectClaim(new Error('DB write failed'));
    await tickPromise;
    expect(core.sendDeviceCommand).not.toHaveBeenCalled();
  });

  it('cleans the single interval on stop', async () => {
    const core = { id: 'core-a', sendDeviceCommand: vi.fn(async () => ({ id: 'cmd_1', status: 'accepted' })) };
    const { scheduler } = makeHarness(
      { ...fullAutomationState(), automations: [scheduleRule()] },
      new Date('2026-01-01T11:00:00Z'), core
    );
    scheduler.start();
    scheduler.stop();
    expect(core.sendDeviceCommand).not.toHaveBeenCalled();
  });
});
