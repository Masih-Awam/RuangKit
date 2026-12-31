import { nowIso, type AppState, type AutomationAction, type AutomationRule } from '@ruangkit/contracts';
import type { ActionOutcome, AutomationExecutionContext } from '../../domain/automationExecutor.ts';
import { applyCommandFeedback } from '../../domain/commandFeedback.ts';
import {
  describeDefinitionIssue,
  findAutomationSource,
  normalizeRuleActions,
  observeAutomationSource,
  type ScalarValue,
} from '../../domain/automationCatalog.ts';

export interface EvaluationDeps {
  allowAutomationRun(userId: string, ruleId: string): boolean;
  /** True only for a strictly newer authoritative ingress observation for this rule/source. */
  acceptFreshObservation(key: string, observedAtIso: string): boolean;
  executeActions(
    state: AppState,
    userId: string,
    rule: AutomationRule,
    traceparent: string,
    manual: boolean,
    context: AutomationExecutionContext
  ): Promise<{ state: AppState; outcome: ActionOutcome }>;
  context: AutomationExecutionContext;
}

function compareCondition(
  value: ScalarValue,
  operator: NonNullable<AutomationRule['trigger']['operator']>,
  threshold: AutomationRule['trigger']['threshold']
): boolean {
  if (operator === '>' || operator === '<') {
    if (typeof value !== 'number' || typeof threshold !== 'number') return false;
    return operator === '>' ? value > threshold : value < threshold;
  }
  if (operator === '==' || operator === 'is') return value === threshold;
  if (operator === 'is_not') return value !== threshold;
  return false;
}

/**
 * Consolidated evaluator over authoritative observation diffs. Runs only on fresh
 * changes to an exact readable source; unknown, stale or replayed values never fire.
 * First observation establishes a persisted baseline without actuation; crossing
 * false->true fires once and re-arms only after the condition becomes false.
 */
export async function evaluateObservationRules(
  before: AppState,
  after: AppState,
  userId: string,
  traceparent: string,
  deps: EvaluationDeps,
  observedAtIso = nowIso(),
  coreId?: string
): Promise<AppState> {
  let state = after;
  const evaluated: Array<{ id: string; conditionMet: boolean | undefined }> = [];
  for (const original of state.automations) {
    if (!original.enabled || !original.trigger || original.trigger.type === 'schedule') continue;
    const source = findAutomationSource(
      state, original.trigger.type, original.trigger.sourceId,
      original.trigger.property ?? original.trigger.pin ?? '',
      original.trigger.endpoint
    );
    // Only this exact source on the ingress Core may establish a baseline or advance its timestamp fence.
    if (!source || !original.trigger.operator || (coreId && source.coreId !== coreId)) continue;
    const priorValue = observeAutomationSource(before, source);
    const currentValue = observeAutomationSource(state, source);
    if (currentValue === undefined) continue; // Offline/unknown observation: preserve baseline, no dispatch.
    if (!deps.acceptFreshObservation(`${userId}:${original.id}:${source.id}`, observedAtIso)) continue;
    const met = compareCondition(currentValue, original.trigger.operator, original.trigger.threshold);
    const wasMet = original.conditionMet;
    evaluated.push({ id: original.id, conditionMet: met });
    // First fresh observation after create/edit/enable/restart establishes baseline without dispatch,
    // even when the cached state already shows the same value.
    if (wasMet === undefined) continue;
    if (priorValue === undefined || priorValue === currentValue || wasMet === true || !met) continue;
    if (describeDefinitionIssue(state, original)) continue;
    if (!deps.allowAutomationRun(userId, original.id)) continue;
    const result = await deps.executeActions(state, userId, original, traceparent, false, deps.context);
    state = result.state;
  }
  const baseline = new Map(evaluated.map((entry) => [entry.id, entry.conditionMet]));
  return {
    ...state,
    automations: state.automations.map((rule) =>
      baseline.has(rule.id) && rule.conditionMet !== baseline.get(rule.id)
        ? { ...rule, conditionMet: baseline.get(rule.id) }
        : rule
    ),
  };
}

/** Shared submission path for automatic evaluation and explicit manual test. */
export async function executeAutomationActions(
  state: AppState,
  userId: string,
  rule: AutomationRule,
  traceparent: string,
  manual: boolean,
  context: AutomationExecutionContext,
  runActions: (
    state: AppState,
    userId: string,
    actions: AutomationAction[],
    traceparent: string,
    context: AutomationExecutionContext
  ) => Promise<ActionOutcome>
): Promise<{ state: AppState; outcome: ActionOutcome }> {
  const issue = describeDefinitionIssue(state, rule);
  if (issue) {
    const invalid = {
      ...state,
      automations: state.automations.map((item) =>
        item.id === rule.id ? { ...item, enabled: false, disabledReason: issue } : item
      ),
    };
    return {
      state: applyCommandFeedback(invalid, {
        action: manual ? 'automation:test' : 'automation:auto',
        submitted: 0, skipped: 1, failed: 0, unknown: 0, traceparent, details: [rule.name, issue],
      }, rule.name),
      outcome: { state: invalid, submitted: 0, skipped: 1, failed: 0, unknown: 0, details: [issue] },
    };
  }
  const outcome = await runActions(state, userId, normalizeRuleActions(rule), traceparent, context);
  let next = applyCommandFeedback(outcome.state, {
    action: manual ? 'automation:test' : 'automation:auto',
    submitted: outcome.submitted,
    skipped: outcome.skipped,
    failed: outcome.failed,
    unknown: outcome.unknown,
    traceparent,
    details: [rule.name, ...outcome.details],
  }, rule.name);
  const result = outcome.submitted === 0
    ? (outcome.failed > 0 ? 'failed' : outcome.unknown > 0 ? 'unknown' : 'skipped')
    : (outcome.failed + outcome.skipped + outcome.unknown > 0 ? 'partial' : 'submitted');
  const attemptAt = nowIso();
  next = {
    ...next,
    automations: next.automations.map((item) =>
      item.id === rule.id ? {
        ...item,
        lastAttempt: attemptAt,
        ...(outcome.submitted > 0 ? { lastRun: attemptAt } : {}),
        lastResult: result,
      } : item
    ),
  };
  return { state: next, outcome };
}
