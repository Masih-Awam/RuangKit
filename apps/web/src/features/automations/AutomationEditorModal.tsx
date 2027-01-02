import React, { useEffect, useMemo, useState } from 'react';
import { X } from 'lucide-react';
import type { AppState, AutomationAction, AutomationRule, WsClientAction } from '@ruangkit/contracts';
import type { WsCommandResult } from '../../shared/session/commandResult.ts';
import { Select } from '../../shared/ui/Select.tsx';
import {
  defaultCondition,
  describeActions,
  describeCondition,
  describeSchedule,
  findUiSource,
  friendlyTimeZone,
  WEEKDAY_LABELS,
  type Scalar,
  type UiSource,
} from './automationCatalog.ts';
import { UnifiedSourcePicker } from './UnifiedSourcePicker.tsx';
import { AutomationActionEditor, actionsToDraft, draftToAutomationAction, type DraftAction } from './AutomationActionEditor.tsx';

interface AutomationEditorModalProps {
  open: boolean;
  state: AppState;
  rule?: AutomationRule | null;
  token?: string | null;
  commandResult?: WsCommandResult | null;
  onClose: () => void;
  onSave: (rule: Omit<AutomationRule, 'id'>, ruleId?: string) => string | undefined;
}

type TriggerMode = 'changes' | 'time';
type Submission = { kind: 'pending'; action: WsClientAction; traceparent: string; prevSeq: number } | { kind: 'error'; message: string } | null;

function browserTimeZone(): string {
  try { return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'; }
  catch { return 'UTC'; }
}

export const AutomationEditorModal: React.FC<AutomationEditorModalProps> = ({
  open, state, rule, token, commandResult, onClose, onSave,
}) => {
  const [name, setName] = useState('');
  const [mode, setMode] = useState<TriggerMode>('changes');
  const [source, setSource] = useState<UiSource | undefined>();
  const [operator, setOperator] = useState<NonNullable<AutomationRule['trigger']['operator']>>('>');
  const [threshold, setThreshold] = useState<Scalar>(30);
  const [time, setTime] = useState('18:00');
  const [days, setDays] = useState<number[]>([0, 1, 2, 3, 4, 5, 6]);
  const [timeZone, setTimeZone] = useState(browserTimeZone);
  const [actions, setActions] = useState<DraftAction[]>([]);
  const [error, setError] = useState('');
  const [submission, setSubmission] = useState<Submission>(null);

  useEffect(() => {
    if (!open) return;
    setName(rule?.name ?? '');
    setActions(rule ? actionsToDraft(rule.actions?.length ? rule.actions : [rule.action]) : []);
    setError('');
    setSubmission(null);
    if (rule?.trigger.type === 'schedule') {
      setMode('time');
      setTime(rule.trigger.schedule?.time ?? '18:00');
      setDays(rule.trigger.schedule?.days ?? [0, 1, 2, 3, 4, 5, 6]);
      setTimeZone(rule.trigger.schedule?.timeZone ?? browserTimeZone());
    } else if (rule) {
      setMode('changes');
      const resolved = findUiSource(state, rule.trigger.type, rule.trigger.sourceId,
        rule.trigger.property ?? rule.trigger.pin ?? '', rule.trigger.endpoint);
      setSource(resolved);
      setOperator(rule.trigger.operator ?? defaultCondition(resolved ?? {
        valueType: 'number',
      } as UiSource).operator);
      setThreshold(rule.trigger.threshold as Scalar);
      if (!resolved) setError('The saved source is no longer available. Choose a new one.');
    } else {
      setMode('changes'); setSource(undefined); setOperator('>'); setThreshold(30);
      setTime('18:00'); setDays([0, 1, 2, 3, 4, 5, 6]); setTimeZone(browserTimeZone());
    }
  }, [open, rule, state]);

  useEffect(() => {
    if (!open || submission?.kind !== 'pending' || !commandResult) return;
    const pending = submission;
    const matches = commandResult.seq > pending.prevSeq &&
      commandResult.action === pending.action &&
      commandResult.traceparent === pending.traceparent;
    if (!matches) return;
    if (!commandResult.ok) {
      setSubmission({ kind: 'error', message: commandResult.problem?.detail || 'The server rejected this rule.' });
      return;
    }
    setSubmission(null);
    onClose();
  }, [open, submission, commandResult, onClose]);

  const chooseSource = (next: UiSource) => {
    setSource(next);
    const condition = defaultCondition(next);
    setOperator(condition.operator);
    setThreshold(condition.threshold);
  };

  const toggleDay = (day: number) => {
    setDays((prev) => prev.includes(day) ? prev.filter((d) => d !== day) : [...prev, day].sort((a, b) => a - b));
  };

  const preview = useMemo(() => {
    const actionsOut: AutomationAction[] = actions.map((draft) => draftToAutomationAction(state, draft));
    const when = mode === 'time'
      ? describeSchedule({ time, days, timeZone })
      : source
        ? `${source.targetLabel} ${describeCondition(state, {
            type: source.targetType, sourceId: source.targetId, sourceLabel: source.targetLabel,
            property: source.property, endpoint: source.endpoint, operator, threshold,
          })}`
        : 'something changes';
    return `When ${when}, then ${describeActions(state, actionsOut) || 'choose an action'}.`;
  }, [mode, time, days, timeZone, source, operator, threshold, actions, state]);

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    if (submission?.kind === 'pending') return;
    const trimmed = name.trim();
    if (!trimmed) { setError('Rule name required.'); return; }
    if (actions.length === 0) { setError('Add at least one action.'); return; }
    if (mode === 'changes' && !source) { setError('Choose a source.'); return; }
    if (mode === 'time' && days.length === 0) { setError('Select at least one day.'); return; }
    setError('');
    const trigger: AutomationRule['trigger'] = mode === 'time'
      ? { type: 'schedule', sourceId: '', sourceLabel: time, threshold: '', schedule: { time, days, timeZone } }
      : {
          type: source!.targetType, sourceId: source!.targetId, sourceLabel: source!.targetLabel,
          property: source!.property, ...(source!.endpoint ? { endpoint: source!.endpoint } : {}),
          ...(source!.targetType === 'virtualPin' ? { pin: source!.property } : {}),
          operator, threshold,
        };
    const payload: Omit<AutomationRule, 'id'> = {
      name: trimmed, enabled: rule?.enabled ?? true, icon: rule?.icon ?? 'cpu',
      trigger, action: draftToAutomationAction(state, actions[0]!),
      actions: actions.map((draft) => draftToAutomationAction(state, draft)),
    };
    const action: WsClientAction = rule ? 'automation:update' : 'automation:add';
    const traceparent = onSave(payload, rule?.id);
    if (traceparent) {
      setSubmission({ kind: 'pending', action, traceparent, prevSeq: commandResult?.seq ?? 0 });
    } else {
      setError('Connection not ready. Your draft is kept; retry saving.');
    }
  };

  if (!open) return null;
  const inputClass = 'px-3 py-1.5 rounded-xl bg-surface-subtle border border-border-strong text-xs text-ink';
  const errorMessage = error || (submission?.kind === 'error' ? submission.message : '');

  return (
    <div className="fixed inset-0 z-50 bg-overlay backdrop-blur-xs flex items-center justify-center p-3 sm:p-4 overflow-y-auto"
      role="dialog" aria-modal="true" aria-label={rule ? 'Edit rule' : 'New rule'}>
      <form onSubmit={submit} noValidate
        className="w-full max-w-xl max-h-[90vh] overflow-y-auto rk-card p-5 space-y-3">
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-sm font-semibold text-ink">{rule ? 'Edit rule' : 'New rule'}</h2>
          <button type="button" onClick={onClose} aria-label="Close rule editor"
            className="w-8 h-8 rounded-full bg-secondary hover:bg-secondary-hover text-ink flex items-center justify-center shrink-0">
            <X className="w-4 h-4" />
          </button>
        </div>

        <input
          type="text" value={name} onChange={(e) => setName(e.target.value)}
          placeholder="Rule name" aria-label="Rule name" aria-invalid={Boolean(errorMessage)}
          className={`w-full ${inputClass}`}
        />

        <section className="space-y-2" aria-label="When">
          <div className="text-[11px] font-semibold uppercase tracking-wide text-ink-muted">When</div>
          <div className="flex flex-wrap gap-1.5">
            {(['changes', 'time'] as const).map((option) => (
              <button key={option} type="button" onClick={() => setMode(option)}
                aria-label={option === 'changes' ? 'When something changes' : 'At a specific time'}
                className={`px-3 py-1.5 rounded-full text-xs font-semibold border ${
                  mode === option ? 'border-selected-border bg-selected text-ink' : 'border-border-strong text-ink-muted'
                }`}>
                {option === 'changes' ? 'Something changes' : 'At a specific time'}
              </button>
            ))}
          </div>
          {mode === 'changes' ? (
            <div className="space-y-2">
              <UnifiedSourcePicker state={state} selected={source} onSelect={chooseSource} idPrefix="rule" />
              {source && (
                <div className="flex flex-wrap items-center gap-2" data-section="condition">
                  {source.valueType === 'boolean' ? (
                    <div className="flex gap-1.5">
                      {([true, false] as const).map((stateValue) => (
                        <button key={String(stateValue)} type="button"
                          onClick={() => { setOperator('is'); setThreshold(stateValue); }}
                          aria-label={stateValue ? 'Turns on' : 'Turns off'}
                          className={`px-3 py-1 rounded-full text-[11px] font-semibold border ${
                            operator === 'is' && threshold === stateValue
                              ? 'border-selected-border bg-selected text-ink'
                              : 'border-border-strong text-ink-muted'
                          }`}>
                          {stateValue ? 'Turns on' : 'Turns off'}
                        </button>
                      ))}
                    </div>
                  ) : (
                    <>
                      <Select
                        ariaLabel="Condition"
                        variant="compact"
                        value={operator}
                        onChange={(next) =>
                          setOperator(next as NonNullable<AutomationRule['trigger']['operator']>)
                        }
                        options={
                          source.valueType === 'number'
                            ? [
                                { value: '>', label: 'Rises above' },
                                { value: '<', label: 'Falls below' },
                                { value: '==', label: 'Equals' },
                              ]
                            : [
                                { value: '==', label: 'Becomes' },
                                { value: 'is_not', label: 'Is not' },
                              ]
                        }
                      />
                      {source.valueType === 'number' ? (
                        <div className="flex items-center gap-1.5">
                          <input type="number" aria-label="Threshold" value={String(threshold)}
                            onChange={(e) => setThreshold(e.target.value === '' ? '' : Number(e.target.value))}
                            className={`w-24 ${inputClass}`} />
                          {source.unit && <span className="text-[11px] text-ink-muted">{source.unit}</span>}
                        </div>
                      ) : (
                        <input type="text" aria-label="Condition value" value={String(threshold)}
                          onChange={(e) => setThreshold(e.target.value)} className={`w-32 ${inputClass}`} />
                      )}
                    </>
                  )}
                </div>
              )}
            </div>
          ) : (
            <div className="space-y-2" data-section="schedule">
              <div className="flex flex-wrap items-center gap-2">
                <input type="time" aria-label="Schedule time" value={time}
                  onChange={(e) => setTime(e.target.value)} className={inputClass} />
                <div className="flex flex-wrap gap-1">
                  {WEEKDAY_LABELS.map((label, day) => (
                    <button key={day} type="button" onClick={() => toggleDay(day)}
                      aria-label={`Day ${label}`} aria-pressed={days.includes(day)}
                      className={`px-2 py-1 rounded-full text-[10px] font-semibold border ${
                        days.includes(day) ? 'border-selected-border bg-selected text-ink' : 'border-border-strong text-ink-muted'
                      }`}>
                      {label}
                    </button>
                  ))}
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <input type="text" aria-label="Timezone" value={timeZone}
                  onChange={(e) => setTimeZone(e.target.value)} className={`flex-1 min-w-[150px] ${inputClass}`} />
                <span className="text-[11px] text-ink-muted">{friendlyTimeZone(timeZone)}</span>
              </div>
            </div>
          )}
        </section>

        <section className="space-y-2" aria-label="Then">
          <div className="text-[11px] font-semibold uppercase tracking-wide text-ink-muted">Then</div>
          <AutomationActionEditor state={state} actions={actions} onChange={setActions}
            token={token} idPrefix="rule" />
        </section>

        <p className="text-xs text-ink-muted px-1" data-preview>{preview}</p>
        {errorMessage && <p role="alert" className="text-xs text-error font-medium">{errorMessage}</p>}

        <div className="flex items-center justify-end gap-2 pt-1">
          <button type="button" onClick={onClose}
            className="px-4 py-2 rounded-full bg-surface text-ink text-xs font-semibold rk-pill-shadow">
            Cancel
          </button>
          <button type="submit" disabled={submission?.kind === 'pending'}
            className="px-4 py-2 rounded-full bg-primary hover:bg-primary-hover text-on-primary text-xs font-semibold disabled:opacity-50">
            {submission?.kind === 'pending' ? 'Saving...' : 'Save rule'}
          </button>
        </div>
      </form>
    </div>
  );
};
