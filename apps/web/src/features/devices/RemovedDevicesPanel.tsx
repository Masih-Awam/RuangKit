import React, { useEffect, useState } from 'react';
import { ChevronDown, ChevronRight } from 'lucide-react';
import {
  parseDeviceRemovalKey,
  type CoreNode,
  type DeviceCommandMapping,
  type RemovedDeviceBinding,
} from '@ruangkit/contracts';
import { SUBMISSION_TIMEOUT_MS } from './provisionModalHelpers.ts';

interface RemovedDevicesPanelProps {
  removedKeys?: string[];
  removedBindings?: Record<string, RemovedDeviceBinding>;
  cores?: readonly CoreNode[];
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

const PROTOCOL_LABELS: Record<string, string> = {
  tuya_local: 'Tuya Local',
  tuya_cloud: 'Tuya Cloud',
  zigbee: 'Zigbee',
  mqtt: 'MQTT',
};

export const RemovedDevicesPanel: React.FC<RemovedDevicesPanelProps> = ({
  removedKeys = [],
  removedBindings = {},
  cores = [],
  commandResult = null,
  onRestore,
}) => {
  const [expanded, setExpanded] = useState(false);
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
      setExpanded(true);
    } else {
      setError('');
    }
  }, [commandResult, pending]);

  useEffect(() => {
    if (!pending) return;
    const timer = window.setTimeout(() => {
      setPending(null);
      setError('Restore outcome unknown (confirmation timeout). Check the device list before retrying.');
      setExpanded(true);
    }, SUBMISSION_TIMEOUT_MS);
    return () => window.clearTimeout(timer);
  }, [pending]);

  if (removedKeys.length === 0) return null;

  const entries = removedKeys
    .map((key) => ({ key, parsed: parseDeviceRemovalKey(key), binding: removedBindings[key] }))
    .filter((entry) => entry.parsed !== null);

  const isOpen = expanded || Boolean(pending);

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
      ...(binding ? {} : { commandTopic: cfg.topic.trim() || null }),
      ...(binding ? {} : powerKey ? { commandKey: powerKey } : {}),
      ...(binding ? {} : commandMapping ? { commandMapping } : {}),
      ...(binding ? {} : powerKey && !commandMapping ? { powerContract: 'state' as const } : {}),
    });
    if (!traceparent) {
      setError('Unable to submit restore (connection unavailable). Removed status kept.');
      setExpanded(true);
      return;
    }
    setError('');
    setPending({ key, traceparent, prevSeq: commandResult?.seq ?? 0 });
  };

  return (
    <section aria-label="Removed devices" className="rounded-2xl border border-border bg-surface-subtle/70">
      <button
        type="button"
        aria-expanded={isOpen}
        disabled={Boolean(pending)}
        onClick={() => setExpanded((prev) => !prev)}
        className="w-full px-3.5 py-2.5 flex items-center justify-between gap-2 text-left text-xs font-semibold text-ink hover:bg-secondary-hover rounded-2xl transition-colors disabled:opacity-60"
      >
        <span className="flex items-center gap-1.5 min-w-0">
          {isOpen ? <ChevronDown className="w-3.5 h-3.5 shrink-0 text-ink-muted" /> : <ChevronRight className="w-3.5 h-3.5 shrink-0 text-ink-muted" />}
          <span className="truncate">Removed devices ({removedKeys.length})</span>
        </span>
        <span className="text-[11px] font-medium text-ink-muted shrink-0">
          {pending ? 'Restoring…' : isOpen ? 'Hide' : error ? 'Error · Manage' : 'Manage'}
        </span>
      </button>

      {isOpen && (
        <div className="px-3.5 pb-3 pt-1 space-y-2 border-t border-border/70">
          {entries.map(({ key, parsed, binding }) => {
            const coreId = parsed!.coreId;
            const coreName = cores.find((c) => c.id === coreId)?.name ?? (coreId || 'Original Core');
            const protocolLabel = PROTOCOL_LABELS[parsed!.protocol] ?? parsed!.protocol;
            const displayName = binding?.name || 'Saved device';
            return (
              <div key={key} className="rounded-xl bg-surface border border-border px-2.5 py-2 space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="min-w-0 flex-1">
                    <div className="text-xs font-semibold text-ink truncate">{displayName}</div>
                    <div className="text-[11px] text-ink-muted truncate">
                      {protocolLabel} · {coreName}
                    </div>
                  </div>
                  {confirmKey !== key && (
                    <button
                      type="button"
                      disabled={Boolean(pending)}
                      onClick={() => { setConfirmKey(key); setError(''); }}
                      className="px-2.5 py-1 rounded-full bg-secondary hover:bg-secondary-hover text-ink text-[11px] font-semibold shrink-0 disabled:opacity-50"
                    >
                      {pending?.key === key ? 'Restoring…' : 'Restore'}
                    </button>
                  )}
                </div>

                {confirmKey === key && (
                  <div className="space-y-2 pt-1 border-t border-border/60">
                    <p className="text-[11px] text-ink-muted">
                      Restores to {coreName} only and reconnects the session without resetting the physical device.
                    </p>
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
                          className="rounded-lg bg-surface-subtle border border-border px-2 py-1 text-[11px]"
                        />
                        <input
                          type="text"
                          aria-label={`Restore power key for ${parsed!.nativeId}`}
                          value={legacyConfig[key]?.powerKey ?? ''}
                          onChange={(e) => setLegacyConfig((prev) => ({
                            ...prev, [key]: { ...(prev[key] ?? { topic: '', powerKey: '', levelKey: '' }), powerKey: e.target.value },
                          }))}
                          placeholder="Power key (optional)"
                          className="rounded-lg bg-surface-subtle border border-border px-2 py-1 text-[11px]"
                        />
                        <input
                          type="text"
                          aria-label={`Restore level key for ${parsed!.nativeId}`}
                          value={legacyConfig[key]?.levelKey ?? ''}
                          onChange={(e) => setLegacyConfig((prev) => ({
                            ...prev, [key]: { ...(prev[key] ?? { topic: '', powerKey: '', levelKey: '' }), levelKey: e.target.value },
                          }))}
                          placeholder="Level key (optional)"
                          className="rounded-lg bg-surface-subtle border border-border px-2 py-1 text-[11px]"
                        />
                      </div>
                    )}
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        disabled={Boolean(pending)}
                        onClick={() => submitRestore(key, binding)}
                        className="px-3 py-1 rounded-full bg-primary hover:bg-primary-hover text-on-primary text-[11px] font-semibold disabled:opacity-50"
                      >
                        Confirm restore
                      </button>
                      <button
                        type="button"
                        disabled={Boolean(pending)}
                        onClick={() => setConfirmKey(null)}
                        className="px-3 py-1 rounded-full bg-secondary hover:bg-secondary-hover text-ink text-[11px] font-semibold"
                      >
                        Cancel
                      </button>
                    </div>
                  </div>
                )}
              </div>
            );
          })}
          {error && <p role="alert" className="text-[11px] text-error">{error}</p>}
        </div>
      )}
    </section>
  );
};
