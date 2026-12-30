import { validationError } from '../../domain/errors.ts';
import type { AppState, AutomationRule } from '@ruangkit/contracts';

export function toggleWorkspaceAutomation(state: AppState, ruleId: string): AppState {
  return { ...state, automations: state.automations.map((rule) => rule.id === ruleId ? { ...rule, enabled: !rule.enabled } : rule) };
}

export function addWorkspaceAutomation(state: AppState, data: Record<string, unknown>): AppState {
  const name = String(data.name ?? '').trim();
  if (!name) throw validationError('Rule name required.', { name: 'Rule name required.' });
  const trigger = data.trigger;
  const action = data.action;
  const triggerTypes = new Set(['virtualPin', 'device', 'schedule']);
  const actionTypes = new Set(['device', 'virtualPin', 'scene']);
  const validScalar = (value: unknown) => typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean';
  if (
    typeof trigger !== 'object' || trigger === null || Array.isArray(trigger) ||
    !triggerTypes.has(String((trigger as Record<string, unknown>).type)) ||
    typeof action !== 'object' || action === null || Array.isArray(action) ||
    !actionTypes.has(String((action as Record<string, unknown>).type)) ||
    typeof (action as Record<string, unknown>).targetId !== 'string' ||
    !validScalar((action as Record<string, unknown>).value)
  ) {
    throw validationError('Automation trigger and action are required and must be valid.', {
      trigger: 'Choose a valid trigger.', action: 'Choose a valid action.',
    });
  }
  const rule = data as unknown as Omit<AutomationRule, 'id'>;
  return { ...state, automations: [...state.automations, { ...rule, id: `auto-${crypto.randomUUID()}`, name }] };
}

export function deleteWorkspaceAutomation(state: AppState, ruleId: string): AppState {
  return { ...state, automations: state.automations.filter((rule) => rule.id !== ruleId) };
}
