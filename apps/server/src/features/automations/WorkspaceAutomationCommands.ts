import { AppError, validationError } from '../../domain/errors.ts';
import {
  MAX_AUTOMATION_ACTIONS,
  MAX_AUTOMATION_RULES,
  validateAutomationAction,
  validateTrigger,
} from '../../domain/automationCatalog.ts';
import type { AppState, AutomationAction, AutomationRule } from '@ruangkit/contracts';

const RULE_ICONS = new Set(['sun', 'shield', 'thermometer', 'cpu', 'zap', 'droplet']);

function requireName(raw: unknown): string {
  const name = typeof raw === 'string' ? raw.trim() : '';
  if (!name || name.length > 80) {
    throw validationError('Rule name required (max 80 characters).', { name: 'Enter a rule name.' });
  }
  return name;
}

function validateCandidate(state: AppState, candidate: AutomationRule): AutomationRule {
  const name = requireName(candidate.name);
  const trigger = validateTrigger(state, candidate.trigger);
  const rawActions = Array.isArray(candidate.actions)
    ? candidate.actions
    : candidate.action ? [candidate.action] : [];
  if (rawActions.length === 0) {
    throw validationError('Add at least one action.', { actions: 'Choose what should happen.' });
  }
  if (rawActions.length > MAX_AUTOMATION_ACTIONS) {
    throw validationError(`At most ${MAX_AUTOMATION_ACTIONS} actions are allowed.`, {
      actions: `Use ${MAX_AUTOMATION_ACTIONS} or fewer actions.`,
    });
  }
  const actions: AutomationAction[] = rawActions.map((action) => validateAutomationAction(state, action));
  return {
    ...candidate,
    name,
    trigger,
    action: actions[0]!,
    actions,
    icon: RULE_ICONS.has(candidate.icon) ? candidate.icon : 'cpu',
    disabledReason: undefined,
  };
}

/** Only definition fields may be supplied by a client; runtime state is server-owned. */
function definitionFields(data: Record<string, unknown>): Pick<AutomationRule, 'name' | 'enabled' | 'icon' | 'trigger' | 'action' | 'actions'> {
  return {
    name: data.name as AutomationRule['name'],
    enabled: (data.enabled as AutomationRule['enabled']) ?? true,
    icon: data.icon as AutomationRule['icon'],
    trigger: data.trigger as AutomationRule['trigger'],
    action: data.action as AutomationRule['action'],
    ...(Array.isArray(data.actions) || data.action !== undefined
      ? { actions: data.actions as AutomationRule['actions'] }
      : {}),
  };
}

export function addWorkspaceAutomation(state: AppState, data: Record<string, unknown>): AppState {
  if (state.automations.length >= MAX_AUTOMATION_RULES) {
    throw validationError(`Rule limit reached (${MAX_AUTOMATION_RULES}).`, {
      automations: 'Remove a rule before adding another.',
    });
  }
  const fields = definitionFields(data);
  const candidate = validateCandidate(state, {
    ...fields,
    id: `auto-${crypto.randomUUID()}`,
    enabled: data.enabled !== false,
  });
  return { ...state, automations: [...state.automations, candidate] };
}

export function updateWorkspaceAutomation(state: AppState, data: Record<string, unknown>): AppState {
  const ruleId = typeof data.ruleId === 'string' ? data.ruleId.trim() : String(data.id ?? '').trim();
  const existing = state.automations.find((rule) => rule.id === ruleId);
  if (!existing) throw new AppError(404, 'Not Found', 'Automation rule not found.', 'automation-not-found');
  const fields = definitionFields({ ...data, enabled: data.enabled ?? existing.enabled, icon: data.icon ?? existing.icon });
  const merged: AutomationRule = {
    ...existing,
    ...fields,
    // Runtime-owned metadata is never client controlled.
    id: existing.id,
    lastRun: existing.lastRun,
    lastAttempt: existing.lastAttempt,
    lastResult: existing.lastResult,
    conditionMet: existing.conditionMet,
    lastScheduleSlot: existing.lastScheduleSlot,
  };
  const validated = validateCandidate(state, merged);
  const definitionChanged =
    JSON.stringify(existing.trigger) !== JSON.stringify(validated.trigger) ||
    JSON.stringify([existing.action, ...(existing.actions ?? [])]) !==
      JSON.stringify([validated.action, ...(validated.actions ?? [])]);
  return {
    ...state,
    automations: state.automations.map((rule) =>
      rule.id === ruleId
        ? {
            ...validated,
            ...(definitionChanged ? { conditionMet: undefined } : {}),
          }
        : rule
    ),
  };
}

export function toggleWorkspaceAutomation(state: AppState, ruleId: string): AppState {
  const existing = state.automations.find((rule) => rule.id === ruleId);
  if (!existing) throw new AppError(404, 'Not Found', 'Automation rule not found.', 'automation-not-found');
  if (!existing.enabled) {
    // Re-validate entire candidate before enabling; invalid persisted definitions stay disabled.
    validateCandidate(state, { ...existing, enabled: true });
  }
  return {
    ...state,
    automations: state.automations.map((rule) =>
      rule.id === ruleId
        ? {
            ...rule,
            enabled: !rule.enabled,
            // Re-enable starts a fresh observation baseline without surprise actuation.
            ...(!rule.enabled ? { conditionMet: undefined } : {}),
          }
        : rule
    ),
  };
}

export function deleteWorkspaceAutomation(state: AppState, ruleId: string): AppState {
  if (!state.automations.some((rule) => rule.id === ruleId)) {
    throw new AppError(404, 'Not Found', 'Automation rule not found.', 'automation-not-found');
  }
  return { ...state, automations: state.automations.filter((rule) => rule.id !== ruleId) };
}
