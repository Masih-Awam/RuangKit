import React, { useMemo, useRef, useState } from 'react';
import { ArrowDown, ArrowUp, Plus, Trash2 } from 'lucide-react';
import type { AppState, AutomationAction, SceneAction } from '@ruangkit/contracts';
import { listTuyaIrCodesRequest, listTuyaIrRemotesRequest } from '../../shared/infrastructure/authClient.ts';
import { Select } from '../../shared/ui/Select.tsx';
import {
  findUiFunction,
  listUiTargets,
  type FunctionKind,
  type Scalar,
  type UiFunction,
  type UiTarget,
} from './automationCatalog.ts';

export type DraftAction =
  | { kind: 'control'; targetType: 'device' | 'virtualPin'; targetId: string; capabilityId: string; endpoint?: string; value: Scalar }
  | { kind: 'scene'; targetId: string }
  | { kind: 'ir'; targetId: string; remoteId: string; codeId: string; remoteLabel?: string; codeLabel?: string };

function actionKind(action: AutomationAction | SceneAction): string {
  return 'type' in action ? action.type : action.targetType;
}

export function actionsToDraft(actions: ReadonlyArray<AutomationAction | SceneAction>): DraftAction[] {
  return actions.map((action) => {
    const kind = actionKind(action);
    if (kind === 'ir') {
      const remoteId = 'remoteId' in action ? action.remoteId ?? '' : '';
      const codeId = 'codeId' in action ? action.codeId ?? '' : '';
      const remoteLabel = 'remoteLabel' in action ? action.remoteLabel : undefined;
      const codeLabel = 'codeLabel' in action ? action.codeLabel : undefined;
      return { kind: 'ir', targetId: action.targetId, remoteId, codeId, remoteLabel, codeLabel };
    }
    if (kind === 'scene') return { kind: 'scene', targetId: action.targetId };
    const capabilityId = action.capabilityId ??
      (kind === 'virtualPin'
        ? ('pin' in action ? action.pin : 'virtualPin' in action ? action.virtualPin : undefined) ?? ''
        : 'power');
    return {
      kind: 'control', targetType: kind === 'virtualPin' ? 'virtualPin' : 'device',
      targetId: action.targetId, capabilityId,
      endpoint: 'endpoint' in action ? action.endpoint : undefined, value: action.value,
    };
  });
}

export function draftToSceneAction(draft: DraftAction): SceneAction {
  if (draft.kind === 'ir') {
    return { targetType: 'ir', targetId: draft.targetId, remoteId: draft.remoteId, codeId: draft.codeId, value: 'press' };
  }
  if (draft.kind === 'scene') return { targetType: 'device', targetId: draft.targetId, capabilityId: 'power', value: true };
  return {
    targetType: draft.targetType, targetId: draft.targetId,
    ...(draft.targetType === 'virtualPin' ? { virtualPin: draft.capabilityId } : {}),
    capabilityId: draft.capabilityId,
    ...(draft.endpoint ? { endpoint: draft.endpoint } : {}),
    value: draft.value,
  };
}

export function draftToAutomationAction(state: AppState, draft: DraftAction): AutomationAction {
  if (draft.kind === 'ir') {
    return {
      type: 'ir', targetId: draft.targetId,
      targetLabel: state.devices.find((d) => d.id === draft.targetId)?.name ?? 'IR blaster',
      remoteId: draft.remoteId, codeId: draft.codeId,
      remoteLabel: draft.remoteLabel, codeLabel: draft.codeLabel, value: 'press',
    };
  }
  if (draft.kind === 'scene') {
    return {
      type: 'scene', targetId: draft.targetId,
      targetLabel: state.scenes.find((s) => s.id === draft.targetId)?.name ?? 'Scene', value: true,
    };
  }
  const fn = findUiFunction(state, draft.targetType, draft.targetId, draft.capabilityId, draft.endpoint);
  return {
    type: draft.targetType, targetId: draft.targetId,
    targetLabel: fn?.targetLabel ?? state.devices.find((d) => d.id === draft.targetId)?.name ??
      state.microcontrollers.find((m) => m.id === draft.targetId)?.name ?? 'Device',
    ...(draft.targetType === 'virtualPin' ? { pin: draft.capabilityId } : {}),
    capabilityId: draft.capabilityId,
    ...(draft.endpoint ? { endpoint: draft.endpoint } : {}),
    value: draft.value,
  };
}

interface AutomationActionEditorProps {
  state: AppState;
  actions: DraftAction[];
  onChange: (actions: DraftAction[]) => void;
  token?: string | null;
  maxActions?: number;
  idPrefix: string;
}

const DEFAULT_VALUE = (fn: UiFunction): Scalar =>
  fn.valueType === 'boolean' ? true
    : fn.valueType === 'enum' ? (fn.enumValues?.[0] ?? '')
      : typeof fn.min === 'number' ? fn.min : 0;

function describeDraft(state: AppState, draft: DraftAction): string {
  if (draft.kind === 'scene') {
    return `Run ${state.scenes.find((s) => s.id === draft.targetId)?.name ?? 'scene'}`;
  }
  if (draft.kind === 'ir') {
    const name = [draft.remoteLabel, draft.codeLabel].filter(Boolean).join(' · ');
    return `Send ${name || 'saved IR command'}`;
  }
  const fn = findUiFunction(state, draft.targetType, draft.targetId, draft.capabilityId, draft.endpoint);
  const target = fn?.targetLabel || state.devices.find((d) => d.id === draft.targetId)?.name ||
    state.microcontrollers.find((m) => m.id === draft.targetId)?.name || 'Device';
  if (fn?.valueType === 'boolean') return `${draft.value === true ? 'Turn on' : 'Turn off'} ${target} · ${fn.functionLabel}`;
  return `Set ${target} · ${fn?.functionLabel ?? draft.capabilityId} to ${String(draft.value)}${fn?.unit ? ` ${fn.unit}` : ''}`;
}

export const AutomationActionEditor: React.FC<AutomationActionEditorProps> = ({
  state, actions, onChange, token, maxActions = 16, idPrefix,
}) => {
  const [composing, setComposing] = useState(false);
  const [kind, setKind] = useState<FunctionKind>('control');
  const [targetQuery, setTargetQuery] = useState('');
  const [targetId, setTargetId] = useState('');
  const [functionId, setFunctionId] = useState('');
  const [value, setValue] = useState<Scalar>(true);
  const [remoteId, setRemoteId] = useState('');
  const [codeId, setCodeId] = useState('');
  const [remotes, setRemotes] = useState<Array<{ id: string; name: string }>>([]);
  const [codes, setCodes] = useState<Array<{ id: string; commandName: string }>>([]);
  const [libraryError, setLibraryError] = useState('');
  const [libraryLoading, setLibraryLoading] = useState(false);
  const irRequestSeq = useRef(0);

  const targets = useMemo(() => listUiTargets(state), [state]);
  const eligibleTargets = useMemo(() => {
    const q = targetQuery.trim().toLowerCase();
    return targets.filter((t) =>
      (kind === 'control' && t.kind !== 'ir' && t.functions.length > 0) ||
      (kind === 'scene' && t.kind === 'device' && state.scenes.some((s) => s.id === t.targetId)) ||
      (kind === 'ir' && t.kind === 'ir')
    ).filter((t) => !q || [t.label, t.roomLabel, t.secondaryLabel].some((p) => p.toLowerCase().includes(q)));
  }, [targets, kind, targetQuery, state.scenes]);
  const selectedTarget = eligibleTargets.find((t) => t.id === targetId) ??
    targets.find((t) => t.id === targetId);
  // Never fall back to the first function on multi-function targets; require explicit choice.
  const selectedFn = selectedTarget?.functions.find((f) =>
    `${f.capabilityId}:${f.endpoint ?? ''}` === functionId
  );
  const scenes = state.scenes;

  const chooseKind = (next: FunctionKind) => {
    irRequestSeq.current += 1;
    setKind(next); setTargetId(''); setFunctionId(''); setTargetQuery('');
    setRemoteId(''); setCodeId(''); setRemotes([]); setCodes([]); setLibraryError('');
  };

  const chooseTarget = (target: UiTarget) => {
    irRequestSeq.current += 1;
    setTargetId(target.id); setFunctionId(''); setRemoteId(''); setCodeId('');
    setRemotes([]); setCodes([]); setLibraryError('');
    if (kind === 'control' && target.functions.length === 1) {
      setFunctionId(`${target.functions[0]!.capabilityId}:${target.functions[0]!.endpoint ?? ''}`);
      setValue(DEFAULT_VALUE(target.functions[0]!));
    }
  };

  const chooseFunction = (fn: UiFunction) => {
    setFunctionId(`${fn.capabilityId}:${fn.endpoint ?? ''}`);
    setValue(DEFAULT_VALUE(fn));
  };

  /** Lists real saved commands only when the user explicitly opens the IR remote picker. */
  const loadIrRemotes = async (target: UiTarget) => {
    if (!token || target.kind !== 'ir') return;
    const device = state.devices.find((d) => d.id === target.targetId);
    if (!device?.tuyaDeviceId || !device.coreId) {
      setLibraryError('IR remote library unavailable.');
      return;
    }
    const seq = ++irRequestSeq.current;
    setLibraryLoading(true); setLibraryError('');
    try {
      const res = await listTuyaIrRemotesRequest(token, device.coreId, device.tuyaDeviceId);
      if (irRequestSeq.current !== seq) return;
      setRemotes(res.remotes ?? []);
    } catch {
      if (irRequestSeq.current === seq) setLibraryError('Could not load saved remotes. Retry to continue.');
    } finally {
      if (irRequestSeq.current === seq) setLibraryLoading(false);
    }
  };

  const loadIrCodes = async (remote: string) => {
    if (!token || !selectedTarget) return;
    const coreId = state.devices.find((d) => d.id === selectedTarget.targetId)?.coreId;
    if (!coreId) { setLibraryError('IR remote library unavailable.'); return; }
    const seq = ++irRequestSeq.current;
    setLibraryLoading(true); setLibraryError('');
    try {
      const res = await listTuyaIrCodesRequest(token, coreId, remote);
      if (irRequestSeq.current !== seq) return;
      setCodes(res.codes ?? []);
      setCodeId('');
    } catch {
      if (irRequestSeq.current === seq) setLibraryError('Could not load saved commands. Retry to continue.');
    } finally {
      if (irRequestSeq.current === seq) setLibraryLoading(false);
    }
  };

  const canCommit = Boolean(
    (kind === 'control' && selectedTarget && selectedFn) ||
    (kind === 'scene' && targetId) ||
    (kind === 'ir' && selectedTarget && remoteId && codeId)
  );

  const commit = () => {
    if (!canCommit) return;
    let draft: DraftAction | undefined;
    if (kind === 'scene') draft = { kind: 'scene', targetId };
    else if (!selectedTarget) return;
    else if (kind === 'ir') {
      const remote = remotes.find((r) => r.id === remoteId);
      const code = codes.find((c) => c.id === codeId);
      draft = {
        kind: 'ir', targetId: selectedTarget.targetId, remoteId, codeId,
        remoteLabel: remote?.name, codeLabel: code?.commandName,
      };
    } else if (selectedFn) {
      draft = {
        kind: 'control',
        targetType: selectedTarget.kind === 'virtualPin' ? 'virtualPin' : 'device',
        targetId: selectedTarget.targetId, capabilityId: selectedFn.capabilityId,
        ...(selectedFn.endpoint ? { endpoint: selectedFn.endpoint } : {}),
        value,
      };
    }
    if (!draft) return;
    irRequestSeq.current += 1;
    onChange([...actions, draft]);
    setComposing(false); setTargetId(''); setFunctionId(''); setTargetQuery('');
    setRemoteId(''); setCodeId(''); setRemotes([]); setCodes([]); setLibraryError('');
  };

  const move = (index: number, delta: number) => {
    const next = [...actions];
    const to = index + delta;
    if (to < 0 || to >= next.length) return;
    [next[index], next[to]] = [next[to]!, next[index]!];
    onChange(next);
  };

  const inputClass = 'px-2.5 py-1.5 rounded-xl bg-surface-subtle border border-border-strong text-xs text-ink';

  return (
    <div className="space-y-2" data-editor="actions">
      {actions.length > 0 && (
        <ol className="space-y-1">
          {actions.map((draft, index) => (
            <li key={`${index}-${describeDraft(state, draft)}`} className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl bg-surface-subtle border border-border-strong">
              <span className="text-[11px] text-ink-muted w-4">{index + 1}.</span>
              <span className="text-xs text-ink truncate flex-1">{describeDraft(state, draft)}</span>
              <button type="button" onClick={() => move(index, -1)} disabled={index === 0}
                aria-label={`Move action ${index + 1} up`} className="p-1 text-ink-muted hover:text-ink disabled:opacity-30">
                <ArrowUp className="w-3 h-3" />
              </button>
              <button type="button" onClick={() => move(index, 1)} disabled={index === actions.length - 1}
                aria-label={`Move action ${index + 1} down`} className="p-1 text-ink-muted hover:text-ink disabled:opacity-30">
                <ArrowDown className="w-3 h-3" />
              </button>
              <button type="button" onClick={() => onChange(actions.filter((_, i) => i !== index))}
                aria-label={`Remove action ${index + 1}`} className="p-1 text-ink-muted hover:text-error">
                <Trash2 className="w-3 h-3" />
              </button>
            </li>
          ))}
        </ol>
      )}

      {!composing ? (
        <button
          type="button"
          disabled={actions.length >= maxActions ||
            (!targets.some((t) => t.kind === 'ir' || t.functions.length > 0) && scenes.length === 0)}
          onClick={() => setComposing(true)}
          className="inline-flex items-center gap-1 px-3 py-1.5 rounded-full bg-secondary hover:bg-secondary-hover text-xs font-semibold text-ink disabled:opacity-40"
        >
          <Plus className="w-3.5 h-3.5" /> Add Action
        </button>
      ) : (
        <div className="p-3 rounded-2xl border border-border-strong bg-surface-subtle/50 space-y-2">
          <div className="flex flex-wrap gap-1.5">
            {(['control', 'scene', 'ir'] as const).map((option) => (
              <button
                key={option}
                type="button"
                onClick={() => chooseKind(option)}
                aria-label={option === 'control' ? 'Control something' : option === 'scene' ? 'Run a scene' : 'Send an IR command'}
                className={`px-2.5 py-1 rounded-full text-[11px] font-semibold border ${
                  kind === option ? 'border-selected-border bg-selected text-ink' : 'border-border-strong text-ink-muted'
                }`}
              >
                {option === 'control' ? 'Control something' : option === 'scene' ? 'Run a scene' : 'Send an IR command'}
              </button>
            ))}
          </div>

          <input
            type="search"
            value={targetQuery}
            onChange={(e) => setTargetQuery(e.target.value)}
            placeholder={kind === 'scene' ? 'Search scenes...' : 'Search devices or remotes...'}
            aria-label={`${idPrefix} action target search`}
            className={`w-full ${inputClass}`}
          />
          <div className="flex flex-wrap gap-1.5 max-h-24 overflow-y-auto">
            {kind === 'scene'
              ? scenes.filter((s) => !targetQuery.trim() || s.name.toLowerCase().includes(targetQuery.trim().toLowerCase()))
                .map((scene) => (
                  <button key={scene.id} type="button" onClick={() => setTargetId(scene.id)}
                    aria-label={`Scene ${scene.name}`}
                    className={`px-2.5 py-1 rounded-full text-[11px] font-medium border ${
                      targetId === scene.id ? 'border-selected-border bg-selected text-ink' : 'border-border-strong text-ink-muted'
                    }`}>
                    {scene.name}
                  </button>
                ))
              : eligibleTargets.map((target) => (
                  <button key={target.id} type="button" onClick={() => {
                    chooseTarget(target);
                    if (kind === 'ir') void loadIrRemotes(target);
                  }}
                    aria-label={`${target.label} — ${target.roomLabel}`}
                    className={`px-2.5 py-1 rounded-full text-[11px] font-medium border ${
                      targetId === target.id ? 'border-selected-border bg-selected text-ink' : 'border-border-strong text-ink-muted'
                    }`}>
                    {target.label} <span className="text-ink-subtle">· {target.roomLabel}</span>
                  </button>
                ))}
            {eligibleTargets.length === 0 && kind !== 'scene' && (
              <p className="text-[11px] text-ink-muted">No eligible targets.</p>
            )}
          </div>

          {kind === 'control' && selectedTarget && (selectedFn || selectedTarget.functions.length > 1) && (
            <div className="space-y-2 pt-1 border-t border-border">
              {selectedTarget.functions.length > 1 && (
                <div className="flex flex-wrap gap-1.5">
                  {selectedTarget.functions.map((fn) => (
                    <button key={fn.id} type="button" onClick={() => chooseFunction(fn)}
                      aria-label={`Function ${fn.functionLabel}`}
                      className={`px-2 py-1 rounded-full text-[11px] border ${
                        selectedFn?.id === fn.id ? 'border-selected-border bg-selected text-ink' : 'border-border-strong text-ink-muted'
                      }`}>
                      {fn.functionLabel}
                    </button>
                  ))}
                </div>
              )}
              {!selectedFn ? (
                <p className="text-[11px] text-ink-muted">Choose a supported function.</p>
              ) : selectedFn.valueType === 'boolean' ? (
                <div className="flex gap-1.5">
                  {[true, false].map((option) => (
                    <button key={String(option)} type="button" onClick={() => setValue(option)}
                      className={`px-3 py-1 rounded-full text-[11px] font-semibold border ${
                        value === option ? 'border-selected-border bg-selected text-ink' : 'border-border-strong text-ink-muted'
                      }`}>
                      {option ? 'Turn on' : 'Turn off'}
                    </button>
                  ))}
                </div>
              ) : selectedFn.valueType === 'enum' ? (
                <Select
                  ariaLabel="Function value"
                  variant="compact"
                  value={String(selectedFn.enumValues?.findIndex((entry) => entry === value) ?? -1)}
                  onChange={(next) => {
                    const option = selectedFn.enumValues?.[Number(next)];
                    if (option !== undefined) setValue(option);
                  }}
                  options={(selectedFn.enumValues ?? []).map((option, index) => ({
                    value: String(index),
                    label: String(option),
                  }))}
                />
              ) : (
                <div className="flex items-center gap-2">
                  <input
                    type="number"
                    aria-label="Function value"
                    value={String(value)}
                    min={selectedFn.min}
                    max={selectedFn.max}
                    step={selectedFn.step ?? 'any'}
                    onChange={(e) => setValue(e.target.value === '' ? '' : Number(e.target.value))}
                    className={`w-28 ${inputClass}`}
                  />
                  {selectedFn.unit && <span className="text-[11px] text-ink-muted">{selectedFn.unit}</span>}
                  {typeof selectedFn.min === 'number' && typeof selectedFn.max === 'number' && (
                    <span className="text-[10px] text-ink-muted">{selectedFn.min}–{selectedFn.max}</span>
                  )}
                </div>
              )}
            </div>
          )}

          {kind === 'ir' && selectedTarget && (
            <div className="space-y-2 pt-1 border-t border-border">
              {!token ? (
                <p className="text-[11px] text-ink-muted">Sign in to load saved IR commands.</p>
              ) : (
                <>
                  <div className="flex flex-wrap gap-1.5">
                    {remotes.map((remote) => (
                      <button key={remote.id} type="button" onClick={() => { setRemoteId(remote.id); void loadIrCodes(remote.id); }}
                        className={`px-2 py-1 rounded-full text-[11px] border ${
                          remoteId === remote.id ? 'border-selected-border bg-selected text-ink' : 'border-border-strong text-ink-muted'
                        }`}>
                        {remote.name}
                      </button>
                    ))}
                    {libraryLoading && <span className="text-[11px] text-ink-muted">Loading library...</span>}
                    {remotes.length === 0 && !libraryLoading && !libraryError && (
                      <span className="text-[11px] text-ink-muted">No saved remotes on this blaster.</span>
                    )}
                  </div>
                  {remoteId && (
                    <div className="flex flex-wrap gap-1.5">
                      {codes.map((code) => (
                        <button key={code.id} type="button" onClick={() => setCodeId(code.id)}
                          className={`px-2 py-1 rounded-full text-[11px] border ${
                            codeId === code.id ? 'border-selected-border bg-selected text-ink' : 'border-border-strong text-ink-muted'
                          }`}>
                          {code.commandName}
                        </button>
                      ))}
                    </div>
                  )}
                  {libraryError && (
                    <div className="flex items-center gap-2">
                      <span role="alert" className="text-[11px] text-error">{libraryError}</span>
                      <button type="button" onClick={() => void loadIrRemotes(selectedTarget)}
                        className="text-[11px] font-semibold text-accent">Retry</button>
                    </div>
                  )}
                </>
              )}
            </div>
          )}

          <div className="flex justify-end gap-2">
            <button type="button" onClick={() => setComposing(false)} className="px-3 py-1 text-[11px] text-ink-muted">Cancel</button>
            <button type="button" disabled={!canCommit} onClick={commit}
              className="px-3 py-1 rounded-full bg-primary text-on-primary text-[11px] font-semibold disabled:opacity-40">
              Add action
            </button>
          </div>
        </div>
      )}
    </div>
  );
};
