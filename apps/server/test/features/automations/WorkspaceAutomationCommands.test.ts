import { describe, expect, it } from 'vitest';
import {
  addWorkspaceAutomation,
  deleteWorkspaceAutomation,
  toggleWorkspaceAutomation,
  updateWorkspaceAutomation,
} from '../../../src/features/automations/WorkspaceAutomationCommands.ts';
import { addWorkspaceScene, deleteWorkspaceScene } from '../../../src/features/presentation/WorkspacePresentationCommands.ts';
import { removeWorkspaceDevice } from '../../../src/features/devices/WorkspaceDeviceCommands.ts';
import { removeWorkspaceCore } from '../../../src/features/core/WorkspaceCoreCommands.ts';
import { describeDefinitionIssue, normalizeRuleActions } from '../../../src/domain/automationCatalog.ts';
import type { AppState } from '@ruangkit/contracts';
import { fullAutomationState } from '../../fixtures/automationFixtures.ts';

const VALID_RULE = {
  name: 'Cool the living room',
  enabled: true,
  icon: 'thermometer' as const,
  trigger: {
    type: 'virtualPin' as const, sourceId: 'mcu-esp', sourceLabel: 'ESP32 V1',
    property: 'V1', pin: 'V1', operator: '>' as const, threshold: 30,
  },
  action: {
    type: 'device' as const, targetId: 'dev-dual', targetLabel: 'Dual Relay',
    capabilityId: 'power', endpoint: '1', value: true,
  },
};

describe('features/automations/WorkspaceAutomationCommands - validation and lifecycle', () => {
  it('normalizes legacy single action into an ordered action list with normalized labels', async () => {
    const state = addWorkspaceAutomation(fullAutomationState(), VALID_RULE);
    const rule = state.automations[0]!;
    expect(rule.actions).toEqual([rule.action]);
    expect(rule.action.targetLabel).toBe('Dual Relay');
    expect(describeDefinitionIssue(state, rule)).toBeUndefined();
  });

  it('supports multiple verified actions and preserves ID on edit with invalid edit rollback', async () => {
    let state = addWorkspaceAutomation(fullAutomationState(), VALID_RULE);
    const id = state.automations[0]!.id;
    state = updateWorkspaceAutomation(state, {
      ruleId: id,
      ...VALID_RULE,
      actions: [
        { ...VALID_RULE.action, endpoint: '1', value: true },
        { ...VALID_RULE.action, endpoint: '2', value: false },
        { type: 'virtualPin', targetId: 'mcu-esp', targetLabel: 'ESP32 V1', capabilityId: 'D1', pin: 'D1', value: true },
      ],
    });
    expect(state.automations[0]!.id).toBe(id);
    expect(normalizeRuleActions(state.automations[0]!)).toHaveLength(3);
    const before = state.automations[0]!;
    expect(() => updateWorkspaceAutomation(state, {
      ruleId: id,
      ...VALID_RULE,
      actions: [{ ...VALID_RULE.action, endpoint: '9' }],
    })).toThrow(/no longer available/);
    expect(state.automations[0]).toBe(before);
  });

  it('rejects malformed triggers/actions, missing IDs and limits explicitly', () => {
    const base = fullAutomationState();
    expect(() => addWorkspaceAutomation(base, {
      ...VALID_RULE,
      trigger: { ...VALID_RULE.trigger, sourceId: 'missing-mcu' },
    })).toThrow(/source or property/);
    expect(() => addWorkspaceAutomation(base, {
      ...VALID_RULE,
      action: { ...VALID_RULE.action, value: 'yes' },
    })).toThrow(/On or Off/);
    expect(() => addWorkspaceAutomation(base, { ...VALID_RULE, actions: [] })).toThrow(/at least one action/);
    expect(() => toggleWorkspaceAutomation(base, 'missing')).toThrow(/not found/i);
    expect(() => deleteWorkspaceAutomation(base, 'missing')).toThrow(/not found/i);
    expect(() => updateWorkspaceAutomation(base, { ruleId: 'missing', ...VALID_RULE })).toThrow(/not found/i);

    const limited = { ...base, automations: Array.from({ length: 500 }, (_, i) => ({ ...VALID_RULE, id: `r-${i}`, actions: [VALID_RULE.action] })) };
    expect(() => addWorkspaceAutomation(limited as never, VALID_RULE)).toThrow(/limit reached/i);
  });

  it('re-validates on enable and keeps invalid persisted definitions inspectable with a reason', async () => {
    const base = fullAutomationState();
    const stale = {
      id: 'legacy', name: 'Stale rule', enabled: false, icon: 'cpu' as const,
      trigger: VALID_RULE.trigger,
      action: { ...VALID_RULE.action, endpoint: 'deleted-gang' },
    } as never;
    const state: AppState = { ...base, automations: [stale] };
    expect(describeDefinitionIssue(state, stale)).toMatch(/no longer available/);
    expect(() => toggleWorkspaceAutomation(state, 'legacy')).toThrow(/no longer available/);
    expect(state.automations[0]!.enabled).toBe(false);
  });

  it('ignores client-injected runtime metadata and resets observation baseline on trigger/action changes', async () => {
    const state = addWorkspaceAutomation(fullAutomationState(), {
      ...VALID_RULE,
      lastRun: '2020-01-01T00:00:00Z', lastAttempt: '2020-01-01T00:00:00Z',
      lastResult: 'submitted', conditionMet: true, lastScheduleSlot: '2020-01-01T18:00',
    } as never);
    const id = state.automations[0]!.id;
    expect(state.automations[0]).not.toHaveProperty('lastRun');
    expect(state.automations[0]).not.toHaveProperty('conditionMet');
    expect(state.automations[0]).not.toHaveProperty('lastScheduleSlot');

    const withBaseline = {
      ...state,
      automations: [{ ...state.automations[0]!, conditionMet: true, lastRun: '2026-01-01T00:00:00Z', lastScheduleSlot: '2026-01-01T18:00' }],
    };
    const renamed = updateWorkspaceAutomation(withBaseline, { ruleId: id, ...VALID_RULE, name: 'Renamed only' });
    expect(renamed.automations[0]!.conditionMet).toBe(true);
    expect(renamed.automations[0]!.lastRun).toBe('2026-01-01T00:00:00Z');

    const changedTrigger = updateWorkspaceAutomation(withBaseline, {
      ruleId: id, ...VALID_RULE,
      trigger: { ...VALID_RULE.trigger, threshold: 28 },
      conditionMet: true, lastRun: '2020-01-01T00:00:00Z',
    } as never);
    expect(changedTrigger.automations[0]!.conditionMet).toBeUndefined();
    expect(changedTrigger.automations[0]!.lastRun).toBe('2026-01-01T00:00:00Z');
    expect(changedTrigger.automations[0]!.lastScheduleSlot).toBe('2026-01-01T18:00');

    const disabled = toggleWorkspaceAutomation(changedTrigger, id);
    expect(disabled.automations[0]!.enabled).toBe(false);
    const enabled = toggleWorkspaceAutomation({
      ...disabled, automations: [{ ...disabled.automations[0]!, conditionMet: true }],
    }, id);
    expect(enabled.automations[0]!.enabled).toBe(true);
    expect(enabled.automations[0]!.conditionMet).toBeUndefined();
  });

  it('disables dependent rules and prunes scene actions when device, scene or Core is removed', async () => {
    let state = addWorkspaceAutomation(fullAutomationState(), VALID_RULE);
    const ruleId = state.automations[0]!.id;
    state = addWorkspaceScene(state, {
      name: 'Evening', accent: 'blue', icon: 'sun',
      actions: [{ targetType: 'device', targetId: 'dev-dual', capabilityId: 'power', endpoint: '1', value: true }],
    });
    const sceneId = state.scenes[0]!.id;
    state = addWorkspaceAutomation(state, {
      ...VALID_RULE, name: 'Scene Rule',
      trigger: { type: 'device', sourceId: 'dev-dual', sourceLabel: 'Dual Relay', property: 'power', endpoint: '1', operator: 'is', threshold: true },
      action: { type: 'scene', targetId: sceneId, targetLabel: 'Evening', value: true },
    });
    expect(state.automations).toHaveLength(2);

    const afterDeviceDelete = removeWorkspaceDevice(state, 'dev-dual');
    expect(afterDeviceDelete.automations.find((r) => r.id === ruleId)?.enabled).toBe(false);
    expect(afterDeviceDelete.automations.find((r) => r.id === ruleId)?.disabledReason).toMatch(/device/i);
    expect(afterDeviceDelete.scenes[0]!.actions).toHaveLength(0);

    const afterSceneDelete = deleteWorkspaceScene(afterDeviceDelete, sceneId);
    expect(afterSceneDelete.automations.find((r) => r.id !== ruleId)?.enabled).toBe(false);
    expect(afterSceneDelete.automations.find((r) => r.id !== ruleId)?.disabledReason).toMatch(/scene/i);

    const registry = { removeCore: () => true, listNodesForOwner: () => [] } as never;
    const ownsCore = () => true;
    expect((await removeWorkspaceCore(afterSceneDelete, 'u1', 'core-a', registry, ownsCore)).devices).toHaveLength(0);
  });
});
