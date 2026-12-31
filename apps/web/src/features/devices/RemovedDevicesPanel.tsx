import React, { useEffect, useState } from 'react';
import { parseDeviceRemovalKey } from '@ruangkit/contracts';
import { SUBMISSION_TIMEOUT_MS } from './provisionModalHelpers.ts';

interface RemovedDevicesPanelProps {
  removedKeys?: string[];
  commandResult?: {
    seq: number;
    action: string;
    traceparent: string;
    ok: boolean;
    problem?: { detail?: string; title?: string };
  } | null;
  onRestore: (payload: { key: string; forceReimport: true; name?: string }) => string | undefined;
}

export const RemovedDevicesPanel: React.FC<RemovedDevicesPanelProps> = ({
  removedKeys = [],
  commandResult = null,
  onRestore,
}) => {
  const [confirmKey, setConfirmKey] = useState<string | null>(null);
  const [pending, setPending] = useState<{ key: string; traceparent: string; prevSeq: number } | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!pending || !commandResult) return;
    if (commandResult.seq <= pending.prevSeq) return;
    if (commandResult.action !== 'device:reimport' || commandResult.traceparent !== pending.traceparent) return;
    setPending(null);
    setConfirmKey(null);
    if (!commandResult.ok) {
      setError(commandResult.problem?.detail || commandResult.problem?.title || 'Restore rejected; removed status was kept.');
    } else {
      setError('');
    }
  }, [commandResult, pending]);

  useEffect(() => {
    if (!pending) return;
    const timer = window.setTimeout(() => {
      setPending(null);
      setError('Restore outcome unknown (confirmation timeout). Check the device list before retrying.');
    }, SUBMISSION_TIMEOUT_MS);
    return () => window.clearTimeout(timer);
  }, [pending]);

  if (removedKeys.length === 0) return null;

  const entries = removedKeys
    .map((key) => ({ key, parsed: parseDeviceRemovalKey(key) }))
    .filter((entry) => entry.parsed !== null);

  return (
    <section aria-label="Removed devices" className="rounded-2xl bg-surface-subtle p-3 space-y-2">
      <div className="text-xs font-semibold text-ink">Removed devices ({removedKeys.length})</div>
      <p className="text-[11px] text-ink-muted">
        Unlinking removes this device from the workspace and disables any active Tuya Local session;
        it does not unpair or reset the physical device. Restore requires explicit confirmation and
        matches only the original Core binding.
      </p>
      {entries.map(({ key, parsed }) => (
        <div key={key} className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-ink-muted">
          <span className="min-w-0 flex-1 truncate font-mono">
            {parsed!.protocol} · {parsed!.coreId || 'core'} · {parsed!.nativeId}
          </span>
          {confirmKey === key ? (
            <span className="flex items-center gap-1.5">
              <button
                type="button"
                disabled={Boolean(pending)}
                onClick={() => {
                  const traceparent = onRestore({ key, forceReimport: true, name: parsed!.nativeId });
                  if (!traceparent) {
                    setError('Unable to submit restore (connection unavailable). Removed status kept.');
                    setConfirmKey(null);
                    return;
                  }
                  setError('');
                  setPending({ key, traceparent, prevSeq: commandResult?.seq ?? 0 });
                }}
                className="px-2 py-1 rounded-full bg-primary text-on-primary text-[10px] font-semibold disabled:opacity-50"
              >
                Confirm restore
              </button>
              <button
                type="button"
                disabled={Boolean(pending)}
                onClick={() => setConfirmKey(null)}
                className="px-2 py-1 rounded-full bg-surface border border-border text-[10px]"
              >
                Cancel
              </button>
            </span>
          ) : (
            <button
              type="button"
              disabled={Boolean(pending)}
              onClick={() => { setConfirmKey(key); setError(''); }}
              className="px-2 py-1 rounded-full bg-secondary text-ink text-[10px] font-semibold disabled:opacity-50"
            >
              {pending?.key === key ? 'Restoring…' : 'Restore'}
            </button>
          )}
        </div>
      ))}
      {error && <p role="alert" className="text-[11px] text-error">{error}</p>}
    </section>
  );
};
