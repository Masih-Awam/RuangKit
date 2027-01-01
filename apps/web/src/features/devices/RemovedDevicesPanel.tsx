import React, { useEffect, useState } from 'react';
import { parseDeviceRemovalKey, type DeviceCommandMapping, type RemovedDeviceBinding } from '@ruangkit/contracts';
import { SUBMISSION_TIMEOUT_MS } from './provisionModalHelpers.ts';

interface RemovedDevicesPanelProps {
  removedKeys?: string[];
  removedBindings?: Record<string, RemovedDeviceBinding>;
  commandResult?: {
    seq: number;
    action: string;
    traceparent: string;
    ok: boolean;
    problem?: { detail?: string; title?: string };
  } | null;
  onRestore: (payload: {
    key: string;
    forceReimport: true;
    name?: string;
    commandTopic?: string | null;
    commandKey?: string;
    commandMapping?: DeviceCommandMapping;
    powerContract?: 'state';
  }) => string | undefined;
}

export const RemovedDevicesPanel: React.FC<RemovedDevicesPanelProps> = ({
  removedKeys = [],
  removedBindings = {},
  commandResult = null,
  onRestore,
}) => {
  const [confirmKey, setConfirmKey] = useState<string | null>(null);
  const [pending, setPending] = useState<{ key: string; traceparent: string; prevSeq: number } | null>(null);
  const [error, setError] = useState('');
  const [legacyConfig, setLegacyConfig] = useState<Record<string, { topic: string; powerKey: string; levelKey: string }>>({});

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
    .map((key) => ({ key, parsed: parseDeviceRemovalKey(key), binding: removedBindings[key] }))
    .filter((entry) => entry.parsed !== null);

  const submitRestore = (key: string, binding?: RemovedDeviceBinding) => {
    const cfg = legacyConfig[key] ?? { topic: '', powerKey: '', levelKey: '' };
    const powerKey = cfg.powerKey.trim();
    const levelKey = cfg.levelKey.trim();
    const commandMapping = powerKey || levelKey
      ? { ...(powerKey ? { power: powerKey } : {}), ...(levelKey ? { level: levelKey } : {}) }
      : undefined;
    const traceparent = onRestore({
      key,
      forceReimport: true,
      // Captured user name stays in backend metadata; never override it with nativeId.
      ...(binding ? {} : { commandTopic: cfg.topic.trim() || null }),
      ...(binding ? {} : powerKey ? { commandKey: powerKey } : {}),
      ...(binding ? {} : commandMapping ? { commandMapping } : {}),
      ...(binding ? {} : powerKey && !commandMapping ? { powerContract: 'state' as const } : {}),
    });
    if (!traceparent) {
      setError('Unable to submit restore (connection unavailable). Removed status kept.');
      return;
    }
    setError('');
    setPending({ key, traceparent, prevSeq: commandResult?.seq ?? 0 });
  };

  return (
    <section aria-label="Removed devices" className="rounded-2xl bg-surface-subtle p-3 space-y-2">
      <div className="text-xs font-semibold text-ink">Removed devices ({removedKeys.length})</div>
      <p className="text-[11px] text-ink-muted">
        Unlinking removes this device from the workspace and disables any active Tuya Local session;
        it does not unpair or reset the physical device. Restore requires explicit confirmation and
        matches only the original Core binding.
      </p>
      {entries.map(({ key, parsed, binding }) => (
        <div key={key} className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-ink-muted">
          <span className="min-w-0 flex-1 truncate font-mono">
            {binding?.name || parsed!.nativeId} · {parsed!.protocol} · {parsed!.coreId || 'core'}
          </span>
          {confirmKey === key ? (
            <div className="w-full space-y-2">
              {!binding && parsed!.protocol === 'mqtt' && (
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-1.5">
                  <input
                    type="text"
                    aria-label={`Restore command topic for ${parsed!.nativeId}`}
                    value={legacyConfig[key]?.topic ?? ''}
                    onChange={(e) => setLegacyConfig((prev) => ({
                      ...prev, [key]: { ...(prev[key] ?? { topic: '', powerKey: '', levelKey: '' }), topic: e.target.value },
                    }))}
                    placeholder="Command topic (blank = telemetry-only)"
                    className="rounded-lg bg-surface border border-border px-2 py-1 text-[11px]"
                  />
                  <input
                    type="text"
                    aria-label={`Restore power key for ${parsed!.nativeId}`}
                    value={legacyConfig[key]?.powerKey ?? ''}
                    onChange={(e) => setLegacyConfig((prev) => ({
                      ...prev, [key]: { ...(prev[key] ?? { topic: '', powerKey: '', levelKey: '' }), powerKey: e.target.value },
                    }))}
                    placeholder="Power key (optional)"
                    className="rounded-lg bg-surface border border-border px-2 py-1 text-[11px]"
                  />
                  <input
                    type="text"
                    aria-label={`Restore level key for ${parsed!.nativeId}`}
                    value={legacyConfig[key]?.levelKey ?? ''}
                    onChange={(e) => setLegacyConfig((prev) => ({
                      ...prev, [key]: { ...(prev[key] ?? { topic: '', powerKey: '', levelKey: '' }), levelKey: e.target.value },
                    }))}
                    placeholder="Level key (optional)"
                    className="rounded-lg bg-surface border border-border px-2 py-1 text-[11px]"
                  />
                </div>
              )}
              <span className="flex items-center gap-1.5">
                <button
                  type="button"
                  disabled={Boolean(pending)}
                  onClick={() => submitRestore(key, binding)}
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
            </div>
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
