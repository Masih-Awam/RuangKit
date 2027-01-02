import React, { useState } from 'react';
import type { TuyaCloudIrOperation } from '@ruangkit/contracts';
import {
  cancelTuyaCloudIrOperationRequest,
  checkTuyaCloudIrLearnRequest,
  saveTuyaCloudIrLearnRequest,
  startTuyaCloudIrLearnRequest,
} from '../../shared/infrastructure/authClient.ts';
import { Select } from '../../shared/ui/Select.tsx';

interface TuyaCloudIrLearnViewProps {
  token: string;
  coreId: string;
  deviceId: string;
  initialOperation?: TuyaCloudIrOperation | null;
  targetRemote?: { remoteId: string; remoteName: string; categoryId: number } | null;
  onBack: () => void;
  onSaved: (remoteId: string) => void;
}

const CATEGORY_OPTIONS = [
  { value: '5', label: 'Air Conditioner (AC)' },
  { value: '2', label: 'Television (TV)' },
  { value: '3', label: 'Set-Top Box' },
  { value: '8', label: 'Fan' },
  { value: '11', label: 'Custom / DIY Appliance' },
];

export const TuyaCloudIrLearnView: React.FC<TuyaCloudIrLearnViewProps> = ({
  token,
  coreId,
  deviceId,
  initialOperation = null,
  targetRemote = null,
  onBack,
  onSaved,
}) => {
  const [categoryId, setCategoryId] = useState(
    String(initialOperation?.categoryId ?? targetRemote?.categoryId ?? 11)
  );
  const [remoteName, setRemoteName] = useState(
    initialOperation?.remoteName ?? targetRemote?.remoteName ?? ''
  );
  const [keyName, setKeyName] = useState(initialOperation?.keyName ?? 'Power');
  const [operation, setOperation] = useState<TuyaCloudIrOperation | null>(initialOperation);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleStart = async () => {
    const trimmedRemote = remoteName.trim();
    const trimmedKey = keyName.trim();
    if (!trimmedRemote || !trimmedKey) {
      setError('Remote name and button name are required.');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const res = await startTuyaCloudIrLearnRequest(token, coreId, {
        deviceId,
        ...(targetRemote ? { remoteId: targetRemote.remoteId } : {}),
        remoteName: trimmedRemote,
        categoryId: Number(categoryId) || 11,
        keyName: trimmedKey,
        requestId: `cir_${Date.now()}`,
      });
      if (res.operation) setOperation(res.operation);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not start Cloud IR learning.');
    } finally {
      setBusy(false);
    }
  };

  const handleCheck = async () => {
    if (!operation) return;
    setBusy(true);
    setError(null);
    try {
      const res = await checkTuyaCloudIrLearnRequest(token, coreId, operation.id);
      if (res.operation) {
        setOperation(res.operation);
        if (res.operation.state === 'waiting') {
          setError('No IR signal detected yet. Point your physical remote at the hub and press once, then click Check Signal.');
        }
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to check captured signal.');
    } finally {
      setBusy(false);
    }
  };

  const handleSave = async () => {
    if (!operation) return;
    setBusy(true);
    setError(null);
    try {
      const res = await saveTuyaCloudIrLearnRequest(token, coreId, operation.id);
      if (res.operation) setOperation(res.operation);
      onSaved(res.remoteId);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save learned Cloud IR button.');
    } finally {
      setBusy(false);
    }
  };

  const handleCancel = async () => {
    if (!operation) {
      onBack();
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const res = await cancelTuyaCloudIrOperationRequest(token, coreId, operation.id);
      setOperation(res.operation ?? null);
      onBack();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to cancel Cloud IR learning.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-4">
      <div>
        <h3 className="text-sm font-bold text-ink">
          {targetRemote ? `Learn Button for ${targetRemote.remoteName}` : 'Learn New Cloud DIY Remote'}
        </h3>
        <p className="text-xs text-ink-muted mt-0.5">
          Uses Tuya Cloud learning mode. No automatic polling is performed—click Check Signal after pressing your physical remote.
        </p>
      </div>

      {!operation || operation.state === 'cancelled' || operation.state === 'saved' ? (
        <div className="space-y-3 rounded-2xl border border-border-subtle bg-surface-muted/40 p-3">
          {!targetRemote && (
            <>
              <div>
                <label className="block text-[11px] font-semibold text-ink-muted mb-1">Appliance Type</label>
                <Select
                  value={categoryId}
                  onChange={setCategoryId}
                  options={CATEGORY_OPTIONS}
                  ariaLabel="Cloud IR appliance type"
                />
              </div>
              <div>
                <label className="block text-[11px] font-semibold text-ink-muted mb-1">Remote Name</label>
                <input
                  type="text"
                  value={remoteName}
                  onChange={(e) => setRemoteName(e.target.value)}
                  placeholder="e.g. Bedroom Fan"
                  maxLength={64}
                  className="w-full rounded-xl border border-border-subtle bg-surface px-3 py-2 text-xs text-ink"
                />
              </div>
            </>
          )}
          <div>
            <label className="block text-[11px] font-semibold text-ink-muted mb-1">Button Name</label>
            <input
              type="text"
              value={keyName}
              onChange={(e) => setKeyName(e.target.value)}
              placeholder="e.g. Power, Speed, Cool 24C"
              maxLength={64}
              className="w-full rounded-xl border border-border-subtle bg-surface px-3 py-2 text-xs text-ink"
            />
          </div>
          <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
            <button
              type="button"
              onClick={onBack}
              className="px-3 py-1.5 rounded-full border border-border-subtle text-xs font-semibold text-ink-muted hover:text-ink"
            >
              Finish Later
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => void handleStart()}
              className="px-4 py-1.5 rounded-full bg-primary hover:bg-primary-hover text-on-primary text-xs font-semibold disabled:opacity-50"
            >
              {busy ? 'Arming…' : 'Start Learning'}
            </button>
          </div>
        </div>
      ) : (
        <div className="space-y-3 rounded-2xl border border-border-subtle bg-surface-muted/40 p-3">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-semibold text-ink">
              {operation.remoteName} · {operation.keyName}
            </span>
            <span className="px-2 py-0.5 rounded-full text-[10px] font-semibold bg-surface border border-border-subtle text-ink-muted">
              {operation.state === 'captured' ? 'Signal captured' : 'Waiting for signal'}
            </span>
          </div>
          {operation.state === 'waiting' ? (
            <p className="text-xs text-ink-muted">
              Point your physical remote at the Tuya IR hub, press the button once, then click <strong>Check Signal</strong>.
            </p>
          ) : (
            <p className="text-xs text-success">
              Signal captured by Tuya Cloud. Click <strong>Save Remote</strong> to persist it to your Cloud remote library.
            </p>
          )}
          <div className="flex flex-wrap items-center justify-end gap-2">
            <button
              type="button"
              disabled={busy}
              onClick={() => void handleCancel()}
              className="px-3 py-1.5 rounded-full border border-border-subtle text-xs font-semibold text-ink-muted hover:text-ink disabled:opacity-50"
            >
              Cancel
            </button>
            {operation.state === 'waiting' ? (
              <button
                type="button"
                disabled={busy}
                onClick={() => void handleCheck()}
                className="px-4 py-1.5 rounded-full bg-primary hover:bg-primary-hover text-on-primary text-xs font-semibold disabled:opacity-50"
              >
                {busy ? 'Checking…' : 'Check Signal'}
              </button>
            ) : (
              <button
                type="button"
                disabled={busy}
                onClick={() => void handleSave()}
                className="px-4 py-1.5 rounded-full bg-primary hover:bg-primary-hover text-on-primary text-xs font-semibold disabled:opacity-50"
              >
                {busy ? 'Saving…' : 'Save Remote'}
              </button>
            )}
          </div>
        </div>
      )}

      {error && (
        <div role="alert" className="rounded-xl border border-error/30 bg-error-bg px-3 py-2 text-xs text-error">
          {error}
        </div>
      )}
    </div>
  );
};
