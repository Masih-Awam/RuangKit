import React, { useEffect, useMemo, useState } from 'react';
import type { CoreNode, Device, TuyaIrImportMode, TuyaIrRemote, TuyaLocalIrCopySummary } from '@ruangkit/contracts';
import {
  copyTuyaIrLibraryRequest,
  listTuyaIrRemotesRequest,
  previewCopyTuyaIrLibraryRequest,
} from '../../shared/infrastructure/authClient.ts';
import { Select } from '../../shared/ui/Select.tsx';

interface TuyaIrCopyViewProps {
  token: string;
  targetDevice: Device;
  targetCoreId: string;
  allDevices: readonly Device[];
  cores: readonly CoreNode[];
  onBack: () => void;
  onCopied: () => void;
}

export const TuyaIrCopyView: React.FC<TuyaIrCopyViewProps> = ({
  token,
  targetDevice,
  targetCoreId,
  allDevices,
  cores,
  onBack,
  onCopied,
}) => {
  const targetCanonicalId = targetDevice.tuyaCanonicalDeviceId || targetDevice.id;
  const targetIrProfile =
    targetDevice.tuyaIrProfile || (targetDevice as { irProfile?: string }).irProfile;
  const sourceBlasters = useMemo(
    () =>
      allDevices.filter(
        (d) =>
          d.tuyaCanonicalDeviceId !== targetCanonicalId &&
          d.tuyaMode === 'local' &&
          (!targetIrProfile || d.tuyaIrProfile === targetIrProfile) &&
          Boolean(d.tuyaCanonicalDeviceId && d.tuyaCanonicalCoreId)
      ),
    [allDevices, targetCanonicalId, targetIrProfile]
  );

  const [sourceKey, setSourceKey] = useState<string>('');
  const [sourceRemotes, setSourceRemotes] = useState<TuyaIrRemote[]>([]);
  const [selectedRemoteName, setSelectedRemoteName] = useState<string>('__all__');
  const [mode, setMode] = useState<TuyaIrImportMode>('reject');
  const [preview, setPreview] = useState<TuyaLocalIrCopySummary | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const selectedSource = useMemo(
    () => sourceBlasters.find((d) => `${d.tuyaCanonicalCoreId}:${d.tuyaCanonicalDeviceId}` === sourceKey) ?? null,
    [sourceBlasters, sourceKey]
  );

  useEffect(() => {
    if (!selectedSource?.tuyaCanonicalCoreId || !selectedSource.tuyaCanonicalDeviceId) {
      setSourceRemotes([]);
      setPreview(null);
      return;
    }
    let cancelled = false;
    setBusy(true);
    setError(null);
    listTuyaIrRemotesRequest(token, selectedSource.tuyaCanonicalCoreId, selectedSource.tuyaCanonicalDeviceId)
      .then((res) => {
        if (!cancelled) {
          setSourceRemotes(res.remotes ?? []);
          setSelectedRemoteName('__all__');
          setPreview(null);
        }
      })
      .catch((err) => {
        if (!cancelled) setError(err instanceof Error ? err.message : 'Failed to load source remotes.');
      })
      .finally(() => {
        if (!cancelled) setBusy(false);
      });
    return () => {
      cancelled = true;
    };
  }, [selectedSource, token]);

  const handlePreview = async () => {
    if (!selectedSource?.tuyaCanonicalCoreId || !selectedSource.tuyaCanonicalDeviceId || !targetCanonicalId) return;
    setBusy(true);
    setError(null);
    try {
      const res = await previewCopyTuyaIrLibraryRequest(token, {
        sourceCoreId: selectedSource.tuyaCanonicalCoreId,
        targetCoreId,
        sourceDeviceId: selectedSource.tuyaCanonicalDeviceId,
        targetDeviceId: targetCanonicalId,
        ...(selectedRemoteName !== '__all__' ? { remotes: [selectedRemoteName] } : {}),
        mode,
      });
      setPreview(res);
    } catch (err) {
      setPreview(null);
      setError(err instanceof Error ? err.message : 'Could not preview copy.');
    } finally {
      setBusy(false);
    }
  };

  const handleCopy = async () => {
    if (!selectedSource?.tuyaCanonicalCoreId || !selectedSource.tuyaCanonicalDeviceId || !targetCanonicalId) return;
    setBusy(true);
    setError(null);
    try {
      await copyTuyaIrLibraryRequest(token, {
        sourceCoreId: selectedSource.tuyaCanonicalCoreId,
        targetCoreId,
        sourceDeviceId: selectedSource.tuyaCanonicalDeviceId,
        targetDeviceId: targetCanonicalId,
        ...(selectedRemoteName !== '__all__' ? { remotes: [selectedRemoteName] } : {}),
        mode,
      });
      onCopied();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Copy failed.');
    } finally {
      setBusy(false);
    }
  };

  const blasterOptions = sourceBlasters.map((d) => {
    const coreName = cores.find((c) => c.id === d.tuyaCanonicalCoreId)?.name ?? d.tuyaCanonicalCoreId ?? 'Core';
    return {
      value: `${d.tuyaCanonicalCoreId}:${d.tuyaCanonicalDeviceId}`,
      label: `${d.name} (${coreName})`,
    };
  });

  const remoteOptions = [
    { value: '__all__', label: `All saved remotes (${sourceRemotes.length})` },
    ...sourceRemotes.map((r) => ({
      value: r.name,
      label: `${r.name} (${r.remoteType === 'ac' ? 'AC' : 'Generic'})`,
    })),
  ];

  return (
    <div className="space-y-4">
      <div>
        <h3 className="text-sm font-bold text-ink">Copy Saved Remote from Another Local Blaster</h3>
        <p className="text-xs text-ink-muted mt-0.5">
          Preserves exact raw bytes and AC settings without re-learning or transmitting IR signals. Verify compatibility on your appliance after copying.
        </p>
      </div>

      {sourceBlasters.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-border-subtle p-5 text-center space-y-2">
          <p className="text-xs font-semibold text-ink">No other compatible Local IR blasters found</p>
          <p className="text-[11px] text-ink-muted">
            Another Local IR blaster with matching profile ({targetIrProfile}) is required to copy saved remotes.
          </p>
          <button
            type="button"
            onClick={onBack}
            className="px-3 py-1.5 rounded-full border border-border-subtle text-xs font-semibold text-ink"
          >
            Back
          </button>
        </div>
      ) : (
        <div className="space-y-3 rounded-2xl border border-border-subtle bg-surface-muted/40 p-3">
          <div>
            <label className="block text-[11px] font-semibold text-ink-muted mb-1">Source Blaster</label>
            <Select
              value={sourceKey}
              onChange={(v) => {
                setSourceKey(v);
                setPreview(null);
              }}
              options={[{ value: '', label: 'Select a compatible Local blaster…' }, ...blasterOptions]}
              ariaLabel="Source Local IR blaster"
            />
          </div>

          {selectedSource && (
            <>
              <div>
                <label className="block text-[11px] font-semibold text-ink-muted mb-1">Remote to Copy</label>
                <Select
                  value={selectedRemoteName}
                  onChange={(v) => {
                    setSelectedRemoteName(v);
                    setPreview(null);
                  }}
                  options={remoteOptions}
                  ariaLabel="Source remote to copy"
                />
              </div>
              <div>
                <label className="block text-[11px] font-semibold text-ink-muted mb-1">If Name Already Exists</label>
                <Select
                  value={mode}
                  onChange={(v) => {
                    setMode(v as TuyaIrImportMode);
                    setPreview(null);
                  }}
                  options={[
                    { value: 'reject', label: 'Cancel on conflict (Safe default)' },
                    { value: 'skip', label: 'Skip existing commands' },
                    { value: 'overwrite', label: 'Overwrite existing commands' },
                  ]}
                  ariaLabel="Copy conflict policy"
                />
              </div>
            </>
          )}

          {preview && (
            <div className="rounded-xl border border-border-subtle bg-surface p-3 text-xs space-y-1">
              <div className="font-semibold text-ink">Copy Preview</div>
              <div className="text-ink-muted">
                New remotes: <strong>{preview.createdRemotes}</strong> · New buttons/settings:{' '}
                <strong>{preview.createdCommands}</strong> · Skipped: <strong>{preview.skippedCommands}</strong> · Updated:{' '}
                <strong>{preview.updatedCommands}</strong>
              </div>
              {preview.conflicts.length > 0 && (
                <div className="text-warning">
                  {preview.conflicts.length} conflict(s) detected ({preview.conflicts.map((c) => c.remote).join(', ')}).
                </div>
              )}
            </div>
          )}

          <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
            <button
              type="button"
              onClick={onBack}
              className="px-3 py-1.5 rounded-full border border-border-subtle text-xs font-semibold text-ink-muted hover:text-ink"
            >
              Back
            </button>
            <button
              type="button"
              disabled={!selectedSource || sourceRemotes.length === 0 || busy}
              onClick={() => void handlePreview()}
              className="px-3.5 py-1.5 rounded-full border border-border-subtle text-xs font-semibold text-ink hover:bg-surface disabled:opacity-50"
            >
              Preview Copy
            </button>
            <button
              type="button"
              disabled={!preview || busy}
              onClick={() => void handleCopy()}
              className="px-4 py-1.5 rounded-full bg-primary hover:bg-primary-hover text-on-primary text-xs font-semibold disabled:opacity-50"
            >
              {busy ? 'Copying…' : 'Confirm Copy'}
            </button>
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
