import React, { useEffect, useState } from 'react';
import { X } from 'lucide-react';
import type { AppState, Scene, WidgetAccent, WsClientAction } from '@ruangkit/contracts';
import type { WsCommandResult } from '../../shared/session/commandResult.ts';
import { describeActions } from './automationCatalog.ts';
import { Select } from '../../shared/ui/Select.tsx';
import { AutomationActionEditor, actionsToDraft, draftToSceneAction, type DraftAction } from './AutomationActionEditor.tsx';

interface SceneEditorModalProps {
  open: boolean;
  state: AppState;
  scene?: Scene | null;
  token?: string | null;
  commandResult?: WsCommandResult | null;
  onClose: () => void;
  onSave: (scene: Omit<Scene, 'id'>, sceneId?: string) => string | undefined;
}

type Submission = { kind: 'pending'; action: WsClientAction; traceparent: string; prevSeq: number } | { kind: 'error'; message: string } | null;

export const SceneEditorModal: React.FC<SceneEditorModalProps> = ({
  open, state, scene, token, commandResult, onClose, onSave,
}) => {
  const [name, setName] = useState('');
  const [icon, setIcon] = useState<Scene['icon']>('sun');
  const [accent, setAccent] = useState<WidgetAccent>('emerald');
  const [actions, setActions] = useState<DraftAction[]>([]);
  const [error, setError] = useState('');
  const [submission, setSubmission] = useState<Submission>(null);

  useEffect(() => {
    if (!open) return;
    setName(scene?.name ?? '');
    setIcon(scene?.icon ?? 'sun');
    setAccent(scene?.accent ?? 'emerald');
    setActions(scene ? actionsToDraft(scene.actions) : []);
    setError('');
    setSubmission(null);
  }, [open, scene]);

  useEffect(() => {
    if (!open || submission?.kind !== 'pending' || !commandResult) return;
    const pending = submission;
    const matches = commandResult.seq > pending.prevSeq &&
      commandResult.action === pending.action &&
      commandResult.traceparent === pending.traceparent;
    if (!matches) return;
    if (!commandResult.ok) {
      setSubmission({ kind: 'error', message: commandResult.problem?.detail || 'The server rejected this scene.' });
      return;
    }
    setSubmission(null);
    onClose();
  }, [open, submission, commandResult, onClose]);

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    if (submission?.kind === 'pending') return;
    if (!name.trim()) { setError('Scene name required.'); return; }
    if (actions.length === 0) { setError('Add at least one action.'); return; }
    setError('');
    const payload: Omit<Scene, 'id'> = {
      name: name.trim(), icon, accent,
      actions: actions.map((draft) => draftToSceneAction(draft)),
    };
    const action: WsClientAction = scene ? 'scene:update' : 'scene:add';
    const traceparent = onSave(payload, scene?.id);
    if (traceparent) setSubmission({ kind: 'pending', action, traceparent, prevSeq: commandResult?.seq ?? 0 });
    else setError('Connection not ready. Your draft is kept; retry saving.');
  };

  if (!open) return null;
  const inputClass = 'px-3 py-1.5 rounded-xl bg-surface-subtle border border-border-strong text-xs text-ink';
  const errorMessage = error || (submission?.kind === 'error' ? submission.message : '');

  return (
    <div className="fixed inset-0 z-50 bg-overlay backdrop-blur-xs flex items-center justify-center p-3 sm:p-4 overflow-y-auto"
      role="dialog" aria-modal="true" aria-label={scene ? 'Edit scene' : 'New scene'}>
      <form onSubmit={submit} noValidate
        className="w-full max-w-xl max-h-[90vh] overflow-y-auto rk-card p-5 space-y-3">
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-sm font-semibold text-ink">{scene ? 'Edit scene' : 'New scene'}</h2>
          <button type="button" onClick={onClose} aria-label="Close scene editor"
            className="w-8 h-8 rounded-full bg-secondary hover:bg-secondary-hover text-ink flex items-center justify-center shrink-0">
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
          <input type="text" value={name} onChange={(e) => setName(e.target.value)}
            placeholder="Scene name" aria-label="Scene name" aria-invalid={Boolean(errorMessage)}
            className={inputClass} />
          <Select
            ariaLabel="Scene icon"
            variant="compact"
            value={icon}
            onChange={(next) => setIcon(next as Scene['icon'])}
            options={[
              { value: 'sun', label: 'Sun' },
              { value: 'moon', label: 'Moon' },
              { value: 'shield', label: 'Shield' },
              { value: 'briefcase', label: 'Work' },
              { value: 'film', label: 'Media' },
            ]}
          />
          <Select
            ariaLabel="Scene accent"
            variant="compact"
            value={accent}
            onChange={(next) => setAccent(next as WidgetAccent)}
            options={[
              { value: 'emerald', label: 'Green' },
              { value: 'amber', label: 'Amber' },
              { value: 'blue', label: 'Sage' },
              { value: 'coral', label: 'Coral' },
              { value: 'purple', label: 'Purple' },
            ]}
          />
        </div>

        <AutomationActionEditor state={state} actions={actions} onChange={setActions}
          token={token} idPrefix="scene" />

        <p className="text-xs text-ink-muted px-1" data-preview>
          {describeActions(state, actions.map((draft) => draftToSceneAction(draft))) || 'Add actions for this scene.'}
        </p>
        {errorMessage && <p role="alert" className="text-xs text-error font-medium">{errorMessage}</p>}

        <div className="flex items-center justify-end gap-2 pt-1">
          <button type="button" onClick={onClose}
            className="px-4 py-2 rounded-full bg-surface text-ink text-xs font-semibold rk-pill-shadow">
            Cancel
          </button>
          <button type="submit" disabled={submission?.kind === 'pending'}
            className="px-4 py-2 rounded-full bg-primary hover:bg-primary-hover text-on-primary text-xs font-semibold disabled:opacity-50">
            {submission?.kind === 'pending' ? 'Saving...' : 'Save scene'}
          </button>
        </div>
      </form>
    </div>
  );
};
