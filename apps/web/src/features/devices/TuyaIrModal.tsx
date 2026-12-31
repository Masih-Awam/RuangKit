import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  TuyaIrCode,
  TuyaIrCommandResponse,
  TuyaIrImportMode,
  TuyaIrImportSummary,
  TuyaIrLibraryDocument,
  TuyaIrOperation,
  TuyaIrRemote,
} from '@ruangkit/contracts';
import { TUYA_IR_PROFILE_WIFI_SYSTEM, isTuyaIrTerminalState, tuyaIrCleanupPending } from '@ruangkit/contracts';
import { ApiProblemError } from '../../shared/infrastructure/authClient.ts';
import { Skeleton } from '../../shared/ui/Skeleton.tsx';
import {
  cancelTuyaIrOperationRequest,
  createTuyaIrCodeRequest,
  createTuyaIrRemoteRequest,
  deleteTuyaIrCodeRequest,
  deleteTuyaIrRemoteRequest,
  exportTuyaIrLibraryRequest,
  getTuyaIrCommandRequest,
  getTuyaIrOperationRequest,
  importTuyaIrLibraryRequest,
  learnTuyaIrRequest,
  listTuyaIrCodesRequest,
  listTuyaIrOperationsRequest,
  listTuyaIrRemotesRequest,
  previewTuyaIrImportRequest,
  remediateTuyaIrOperationRequest,
  renameTuyaIrCodeRequest,
  renameTuyaIrRemoteRequest,
  sendTuyaIrCodeRequest,
} from '../../shared/infrastructure/authClient.ts';

export interface TuyaIrDeviceRef {
  id: string;
  name: string;
  coreId?: string;
  tuyaMode?: 'local' | 'cloud';
  irProfile?: string;
  online?: boolean;
}

interface TuyaIrModalProps {
  token: string | null;
  coreId: string;
  device: TuyaIrDeviceRef;
  onClose: () => void;
}

function errorText(err: unknown): string {
  if (err instanceof ApiProblemError) {
    const code = err.problem.errorCode ? ` [${err.problem.errorCode}${err.problem.stage ? `/${err.problem.stage}` : ''}]` : '';
    return `${err.problem.title}: ${err.problem.detail}${code}${err.problem.traceId ? ` (trace ${err.problem.traceId})` : ''}`;
  }
  return err instanceof Error ? err.message : 'Tuya IR request failed';
}

function makeRequestId(prefix: string): string {
  const random = typeof crypto !== 'undefined' && 'randomUUID' in crypto
    ? crypto.randomUUID().replace(/-/g, '')
    : `${Date.now()}${Math.floor(Math.random() * 1_000_000)}`;
  return `${prefix}_${random}`.slice(0, 120);
}

function isCanonicalId(value: string | undefined): value is string {
  return typeof value === 'string' && /^d_[A-Za-z0-9_-]+$/.test(value);
}

function validIrTarget(device: TuyaIrDeviceRef, coreId: string): boolean {
  return (
    isCanonicalId(device.id) &&
    Boolean(coreId) &&
    device.tuyaMode === 'local' &&
    device.irProfile === TUYA_IR_PROFILE_WIFI_SYSTEM
  );
}

function arrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  let binary = '';
  const chunk = 0x8000;
  for (let offset = 0; offset < bytes.length; offset += chunk) {
    binary += String.fromCharCode(...bytes.subarray(offset, Math.min(bytes.length, offset + chunk)));
  }
  return btoa(binary);
}

export const TuyaIrModal: React.FC<TuyaIrModalProps> = ({ token, coreId, device, onClose }) => {
  const supported = validIrTarget(device, coreId) && Boolean(token);
  const [remotes, setRemotes] = useState<TuyaIrRemote[]>([]);
  const [selectedRemoteId, setSelectedRemoteId] = useState('');
  const [codes, setCodes] = useState<TuyaIrCode[]>([]);
  const [codesLoading, setCodesLoading] = useState(false);
  const [operation, setOperation] = useState<TuyaIrOperation | null>(null);
  const [lastCommand, setLastCommand] = useState<TuyaIrCommandResponse | null>(null);
  const [playbackPending, setPlaybackPending] = useState(false);
  const [unresolvedPlayback, setUnresolvedPlayback] = useState<{ codeId: string; requestId: string; commandId?: string } | null>(null);
  const [refreshingStatus, setRefreshingStatus] = useState(false);
  const [exportingLibrary, setExportingLibrary] = useState(false);
  const [importingLibrary, setImportingLibrary] = useState(false);
  const [importMode, setImportMode] = useState<TuyaIrImportMode>('reject');
  const [importFileName, setImportFileName] = useState('');
  const [importBase64, setImportBase64] = useState<string | null>(null);
  const [importPreview, setImportPreview] = useState<TuyaIrImportSummary | null>(null);
  const [importFileError, setImportFileError] = useState<string | null>(null);
  const [importNotice, setImportNotice] = useState<string | null>(null);
  const [pollError, setPollError] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [newRemoteName, setNewRemoteName] = useState('');
  const [renameRemoteName, setRenameRemoteName] = useState('');
  const [newCodeName, setNewCodeName] = useState('');
  const [newRawCode, setNewRawCode] = useState('');
  const [overwrite, setOverwrite] = useState(false);
  const [learnRemote, setLearnRemote] = useState('');
  const [learnCommand, setLearnCommand] = useState('');
  const [learnTimeout, setLearnTimeout] = useState(30);
  const [renameCodeId, setRenameCodeId] = useState('');
  const [renameCodeName, setRenameCodeName] = useState('');
  const codeReadSeq = useRef(0);
  const importReadSeq = useRef(0);
  const playbackSeq = useRef(0);
  const playbackTimerRef = useRef<number | undefined>(undefined);
  const playbackIdentityRef = useRef<{ codeId: string; requestId: string } | null>(null);
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      importReadSeq.current += 1;
      playbackSeq.current += 1;
      if (playbackTimerRef.current !== undefined) {
        window.clearTimeout(playbackTimerRef.current);
        playbackTimerRef.current = undefined;
      }
    };
  }, []);

  const selectedRemote = useMemo(
    () => remotes.find((remote) => remote.id === selectedRemoteId) ?? null,
    [remotes, selectedRemoteId]
  );
  const activeOperation = Boolean(operation && !isTuyaIrTerminalState(operation.state));
  const cleanupPending = operation ? tuyaIrCleanupPending(operation) : false;
  const offline = device.online === false;
  const inputClass =
    'rounded-xl border border-border-strong bg-surface-subtle px-2 py-1 text-xs text-ink placeholder:text-ink-subtle focus:outline-none focus:ring-2 focus:ring-focus disabled:opacity-50';
  const writesBlocked =
    busy || activeOperation || cleanupPending || !supported || codesLoading ||
    playbackPending || importingLibrary || offline || loadError !== null;

  const run = useCallback(async (action: () => Promise<void>) => {
    if (mounted.current) setError(null);
    setBusy(true);
    try {
      await action();
    } catch (err) {
      if (mounted.current) setError(errorText(err));
    } finally {
      if (mounted.current) setBusy(false);
    }
  }, []);

  const loadCodesFor = useCallback(async (remoteId: string): Promise<void> => {
    const seq = ++codeReadSeq.current;
    setCodes([]);
    if (!token || !remoteId || !supported) {
      setCodesLoading(false);
      return;
    }
    setCodesLoading(true);
    try {
      const response = await listTuyaIrCodesRequest(token, coreId, remoteId);
      if (mounted.current && seq === codeReadSeq.current) {
        setCodes(response.codes);
        setLoadError(null);
      }
      return;
    } catch (err) {
      if (mounted.current && seq === codeReadSeq.current) {
        setCodes([]);
        setError(errorText(err));
      }
      return;
    } finally {
      if (mounted.current && seq === codeReadSeq.current) {
        setCodesLoading(false);
      }
    }
  }, [coreId, supported, token]);

  const loadRemotes = useCallback(async (preferRemoteName?: string): Promise<TuyaIrRemote[]> => {
    if (!token || !supported) return [];
    const response = await listTuyaIrRemotesRequest(token, coreId, device.id);
    if (!mounted.current) return response.remotes;
    setLoadError(null);
    setRemotes(response.remotes);
    setSelectedRemoteId((current) => {
      if (preferRemoteName) {
        const learned = response.remotes.find((remote) => remote.name === preferRemoteName);
        if (learned) return learned.id;
      }
      if (current && response.remotes.some((remote) => remote.id === current)) return current;
      return response.remotes[0]?.id ?? '';
    });
    return response.remotes;
  }, [coreId, device.id, supported, token]);
  const refreshAfterLearn = useCallback(async (remoteName: string) => {
    const refreshed = await loadRemotes(remoteName);
    const learned = refreshed.find((remote) => remote.name === remoteName);
    if (learned) {
      setSelectedRemoteId(learned.id);
      await loadCodesFor(learned.id);
    }
  }, [loadCodesFor, loadRemotes]);

  useEffect(() => {
    if (!supported || !token) return;
    let cancelled = false;
    void run(async () => {
      try {
        await loadRemotes();
      } catch (err) {
        setLoadError(errorText(err));
        throw err;
      }
      if (cancelled) return;
      let operations;
      try {
        operations = await listTuyaIrOperationsRequest(token, coreId, device.id);
      } catch (err) {
        setLoadError(errorText(err));
        throw err;
      }
      if (cancelled || !mounted.current) return;
      const active = operations.operations.find((op) => !isTuyaIrTerminalState(op.state));
      const pendingCleanup = operations.operations.find((op) => tuyaIrCleanupPending(op));
      const restored = active ?? pendingCleanup;
      if (restored) {
        setOperation(restored);
        setLearnRemote(restored.remoteName);
        setLearnCommand(restored.commandName ?? '');
      }
    });
    return () => { cancelled = true; };
  }, [coreId, device.id, loadRemotes, run, supported, token]);

  useEffect(() => {
    if (!supported) return;
    void loadCodesFor(selectedRemoteId);
  }, [loadCodesFor, selectedRemoteId, supported]);

  useEffect(() => {
    if (!supported || !operation || isTuyaIrTerminalState(operation.state) || !token) return;
    let cancelled = false;
    let timer: number | undefined;
    const operationId = operation.id;
    const tick = async () => {
      if (cancelled || !mounted.current) return;
      try {
        const updated = await getTuyaIrOperationRequest(token, coreId, operationId);
        if (cancelled || !mounted.current) return;
        setPollError(null);
        setOperation(updated);
        if (isTuyaIrTerminalState(updated.state)) {
          if (updated.state === 'completed') {
            await refreshAfterLearn(updated.remoteName);
          } else {
            await loadRemotes();
          }
          return;
        }
      } catch (err) {
        if (cancelled || !mounted.current) return;
        setPollError(errorText(err));
      }
      timer = window.setTimeout(() => { void tick(); }, 400);
    };
    timer = window.setTimeout(() => { void tick(); }, 400);
    return () => {
      cancelled = true;
      if (timer !== undefined) window.clearTimeout(timer);
    };
  }, [coreId, loadRemotes, operation?.id, operation?.state, refreshAfterLearn, supported, token]);

  const confirmDelete = (label: string): boolean =>
    window.confirm(`Delete ${label}? This removes the saved IR metadata.`);

  const addRemote = () => run(async () => {
    if (!token || writesBlocked || !newRemoteName.trim()) return;
    const created = await createTuyaIrRemoteRequest(token, coreId, device.id, newRemoteName.trim());
    setNewRemoteName('');
    await loadRemotes();
    setSelectedRemoteId(created.id);
  });

  const renameRemote = () => run(async () => {
    if (!token || writesBlocked || !selectedRemote || !renameRemoteName.trim()) return;
    await renameTuyaIrRemoteRequest(token, coreId, selectedRemote.id, renameRemoteName.trim());
    setRenameRemoteName('');
    await loadRemotes();
  });

  const removeRemote = (remoteId: string, name: string) => run(async () => {
    if (!token || writesBlocked || !confirmDelete(`remote ${name}`)) return;
    await deleteTuyaIrRemoteRequest(token, coreId, remoteId);
    await loadRemotes();
  });

  const addCode = () => run(async () => {
    if (!token || writesBlocked || !selectedRemoteId || !newCodeName.trim() || !newRawCode.trim()) return;
    await createTuyaIrCodeRequest(token, coreId, selectedRemoteId, {
      commandName: newCodeName.trim(),
      rawCode: newRawCode.trim(),
      overwrite,
    });
    setNewCodeName('');
    setNewRawCode('');
    setOverwrite(false);
    await loadCodesFor(selectedRemoteId);
  });

  const renameCode = (codeId: string) => run(async () => {
    if (!token || writesBlocked || !renameCodeName.trim()) return;
    await renameTuyaIrCodeRequest(token, coreId, codeId, renameCodeName.trim());
    setRenameCodeId('');
    setRenameCodeName('');
    await loadCodesFor(selectedRemoteId);
  });

  const removeCode = (codeId: string, name: string) => run(async () => {
    if (!token || writesBlocked || !confirmDelete(`code ${name}`)) return;
    await deleteTuyaIrCodeRequest(token, coreId, codeId);
    await loadCodesFor(selectedRemoteId);
  });

  const pollPlayback = useCallback(async (commandId: string, codeId: string, requestId: string, seq: number) => {
    if (!token) return;
    let attempts = 0;
    let failures = 0;
    const tick = async () => {
      if (!mounted.current || seq !== playbackSeq.current) return;
      attempts += 1;
      try {
        const command = await getTuyaIrCommandRequest(token, coreId, commandId);
        if (!mounted.current || seq !== playbackSeq.current) return;
        setLastCommand(command);
        failures = 0;
        if (['confirmed', 'failed', 'timeout', 'unknown'].includes(command.status)) {
          setPlaybackPending(false);
          if (command.status === 'unknown') {
            setUnresolvedPlayback({ codeId, requestId: command.requestId ?? requestId, commandId: command.id });
          } else {
            setUnresolvedPlayback((current) =>
              current && (current.commandId === command.id || (current.codeId === codeId && current.requestId === requestId))
                ? null
                : current
            );
          }
          return;
        }
      } catch {
        failures += 1;
      }
      if (attempts >= 6 || failures >= 3) {
        setPlaybackPending(false);
        setUnresolvedPlayback((current) =>
          current?.commandId === commandId ? current : { codeId, requestId, commandId }
        );
        setError('Playback status polling stopped or journal refresh failed; state is unknown. Use Refresh status before any new press; no automatic resend was attempted.');
        return;
      }
      playbackTimerRef.current = window.setTimeout(() => { void tick(); }, 400);
    };
    playbackTimerRef.current = window.setTimeout(() => { void tick(); }, 400);
  }, [coreId, token]);

  const playCode = (codeId: string) => run(async () => {
    if (!token || writesBlocked || playbackPending) return;
    const existing = unresolvedPlayback?.codeId === codeId ? unresolvedPlayback : null;
    if (unresolvedPlayback && !existing) {
      setError('Resolve or explicitly acknowledge the unknown playback outcome before pressing another code; no request was sent.');
      return;
    }
    const requestId = existing?.requestId ?? makeRequestId('ir');
    const seq = ++playbackSeq.current;
    playbackIdentityRef.current = { codeId, requestId };
    if (playbackTimerRef.current !== undefined) {
      window.clearTimeout(playbackTimerRef.current);
      playbackTimerRef.current = undefined;
    }
    setPlaybackPending(true);
    let result;
    try {
      result = await sendTuyaIrCodeRequest(token, coreId, codeId, requestId);
    } catch (err) {
      if (!mounted.current || seq !== playbackSeq.current) return;
      setPlaybackPending(false);
      const definiteRejection =
        err instanceof ApiProblemError &&
        err.problem.status >= 400 &&
        err.problem.status < 500;
      if (definiteRejection) {
        if (!existing) setUnresolvedPlayback(null);
        setError(existing
          ? `Playback rejected: ${errorText(err)}. The previous request outcome remains unknown; use Refresh status or acknowledge before a new press.`
          : `Playback rejected: ${errorText(err)}`);
        return;
      }
      setUnresolvedPlayback({ codeId, requestId });
      setError(
        `Playback outcome unknown — Core may have accepted the request; this is not a definite rejection. Use Refresh status when a command ID is known, or press again to resolve the same request identity; no automatic resend occurred. (${errorText(err)})`
      );
      return;
    }
    if (!mounted.current || seq !== playbackSeq.current) return;
    setLastCommand(result);
    if (['confirmed', 'failed', 'timeout', 'unknown'].includes(result.status)) {
      setPlaybackPending(false);
      if (result.status === 'unknown') {
        setUnresolvedPlayback({ codeId, requestId: result.requestId ?? requestId, commandId: result.id });
      } else {
        setUnresolvedPlayback((current) =>
          current && (current.commandId === result.id || (current.codeId === codeId && current.requestId === requestId))
            ? null
            : current
        );
      }
      return;
    }
    void pollPlayback(result.id, codeId, requestId, seq);
  });

  const refreshPlaybackStatus = () => run(async () => {
    if (!token || !lastCommand) return;
    setRefreshingStatus(true);
    try {
      const command = await getTuyaIrCommandRequest(token, coreId, lastCommand.id);
      if (!mounted.current) return;
      setLastCommand(command);
      if (['confirmed', 'failed', 'timeout', 'unknown'].includes(command.status)) {
        setPlaybackPending(false);
        if (command.status === 'unknown') {
          const identity = playbackIdentityRef.current;
          setUnresolvedPlayback((current) => ({
            codeId: current?.codeId ?? identity?.codeId ?? '',
            requestId: current?.requestId ?? identity?.requestId ?? command.requestId ?? '',
            commandId: command.id,
          }));
        } else {
          setUnresolvedPlayback((current) =>
            current && (current.commandId === command.id || current.requestId === command.requestId)
              ? null
              : current
          );
        }
      }
    } finally {
      if (mounted.current) setRefreshingStatus(false);
    }
  });

  const acknowledgeUnknownPlayback = () => {
    if (!mounted.current) return;
    setUnresolvedPlayback(null);
    setError(null);
  };

  const exportLibrary = (selection?: { remotes?: string[]; commands?: string[] }) => run(async () => {
    if (!token || !supported || exportingLibrary) return;
    setExportingLibrary(true);
    try {
      const document: TuyaIrLibraryDocument = await exportTuyaIrLibraryRequest(token, coreId, device.id, selection);
      if (!mounted.current) return;
      const blob = new Blob([JSON.stringify(document, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      try {
        const anchor = window.document.createElement('a');
        anchor.href = url;
        anchor.download = 'ruangkit-ir-library.ruangkit-ir.json';
        anchor.click();
      } finally {
        URL.revokeObjectURL(url);
      }
      setImportNotice('IR library exported to a local file; raw codes were not logged or stored in browser state.');
    } finally {
      if (mounted.current) setExportingLibrary(false);
    }
  });

  const selectImportFile = async (file: File | undefined) => {
    if (!file || !token || !supported) return;
    const seq = ++importReadSeq.current;
    setImportFileName(file.name);
    setImportPreview(null);
    setImportNotice(null);
    setImportFileError(null);
    setImportBase64(null);
    if (file.size > 256 * 1024) {
      setImportFileError('IR library file exceeds the bounded 256 KiB limit.');
      return;
    }
    try {
      const encoded = arrayBufferToBase64(await file.arrayBuffer());
      if (!mounted.current || seq !== importReadSeq.current) return;
      const preview = await previewTuyaIrImportRequest(token, coreId, device.id, encoded, importMode);
      if (!mounted.current || seq !== importReadSeq.current) return;
      setImportBase64(encoded);
      setImportPreview(preview);
    } catch (err) {
      if (mounted.current && seq === importReadSeq.current) {
        setImportFileError(errorText(err));
      }
    }
  };

  const confirmImport = () => run(async () => {
    if (!token || !supported || !importBase64 || importingLibrary) return;
    setImportingLibrary(true);
    try {
      const summary = await importTuyaIrLibraryRequest(token, coreId, device.id, importBase64, importMode);
      if (!mounted.current) return;
      setImportPreview(summary);
      setImportBase64(null);
      setImportNotice(
        `Import complete (${summary.mode}): ${summary.createdRemotes} remotes created, ` +
        `${summary.createdCommands} commands created, ${summary.updatedCommands} updated, ${summary.skippedCommands} skipped.`
      );
      const currentRemoteId = selectedRemoteId;
      await loadRemotes();
      if (currentRemoteId) await loadCodesFor(currentRemoteId);
    } finally {
      if (mounted.current) setImportingLibrary(false);
    }
  });

  const startLearn = () => run(async () => {
    if (!token || writesBlocked || !learnRemote.trim() || !learnCommand.trim()) return;
    const started = await learnTuyaIrLearn(token, coreId, {
      deviceId: device.id,
      remote: learnRemote.trim(),
      command: learnCommand.trim(),
      timeoutSeconds: learnTimeout,
      overwrite,
      requestId: makeRequestId('learn'),
    });
    setOperation(started);
    if (isTuyaIrTerminalState(started.state) && started.state === 'completed') {
      await refreshAfterLearn(started.remoteName);
    }
  });

  const cancelLearn = () => run(async () => {
    if (!token || !operation || !activeOperation) return;
    setOperation(await cancelTuyaIrOperationRequest(token, coreId, operation.id));
  });

  const remediate = () => run(async () => {
    if (!token || !operation || !cleanupPending) return;
    setOperation(await remediateTuyaIrOperationRequest(token, coreId, operation.id));
  });

  if (!supported) {
    return (
      <div role="dialog" aria-label="Tuya Local IR" className="fixed inset-0 z-50 bg-overlay flex items-center justify-center p-4">
        <div className="rk-card w-full max-w-xl p-5 space-y-3 bg-surface">
          <h2 className="text-base font-semibold text-ink">Tuya Local IR — {device.name}</h2>
          <div role="alert" className="text-xs rounded-xl border border-error-border bg-error-bg text-error p-3">
            Local IR unavailable: this device needs a synchronized canonical Core device ID, the exact verified Local IR profile
            ({TUYA_IR_PROFILE_WIFI_SYSTEM}), an explicit Local adapter source and Core owner session. No IR request was sent.
          </div>
          <button type="button" onClick={onClose} className="px-3 py-1 rounded-full bg-secondary text-ink hover:bg-secondary-hover text-xs font-semibold">Close</button>
        </div>
      </div>
    );
  }

  return (
    <div role="dialog" aria-label="Tuya Local IR" className="fixed inset-0 z-50 bg-overlay flex items-center justify-center p-4">
      <div className="rk-card w-full max-w-2xl max-h-[90vh] overflow-auto p-5 space-y-4 bg-surface">
        <div className="flex items-start justify-between gap-3">
          <div>
            <h2 className="text-base font-semibold text-ink">Tuya Local IR — {device.name}</h2>
            <p className="text-xs text-ink-muted">
              Local IR library ({TUYA_IR_PROFILE_WIFI_SYSTEM}); independent from Tuya Cloud credentials, inventory and commands.
              Closing this window does not cancel an active learn operation owned by Core.
            </p>
          </div>
          <button type="button" onClick={onClose} className="text-xs font-semibold px-2 py-1 rounded-full bg-secondary">Close</button>
        </div>

        {offline && <div role="alert" className="text-xs rounded-xl border border-warning-border bg-warning-bg p-3 text-warning">Device is offline; IR writes are disabled. Cleanup remediation remains available when the session recovers.</div>}
        {loadError && <div role="alert" className="text-xs rounded-xl border border-warning-border bg-warning-bg p-3 text-warning">IR library refresh failed: {loadError}</div>}
        {error && <div role="alert" className="text-xs rounded-xl border border-error-border bg-error-bg text-error p-3">{error}</div>}
        {pollError && <div role="alert" className="text-xs rounded-xl border border-warning-border bg-warning-bg p-3 text-warning">Operation status refresh failed: {pollError}. Retrying…</div>}

        <section aria-label="IR remotes" className="space-y-2">
          <h3 className="text-xs font-semibold uppercase tracking-wide text-ink-muted">Remotes</h3>
          <div className="flex flex-wrap gap-2">
            <input aria-label="New remote name" value={newRemoteName} maxLength={64} onChange={(e) => setNewRemoteName(e.target.value)} placeholder="Remote name" className={inputClass} />
            <button type="button" disabled={writesBlocked || !newRemoteName.trim()} onClick={() => void addRemote()} className="px-3 py-1 rounded-full bg-primary hover:bg-primary-hover text-on-primary text-xs font-semibold">Create remote</button>
          </div>
          <div className="flex flex-wrap gap-2">
            {remotes.map((remote) => (
              <button key={remote.id} type="button" onClick={() => setSelectedRemoteId(remote.id)} className={`px-3 py-1 rounded-full text-xs ${remote.id === selectedRemoteId ? 'border border-selected-border bg-selected text-ink' : 'bg-secondary text-ink'}`}>
                {remote.name}
              </button>
            ))}
            {remotes.length === 0 && <span className="text-xs text-ink-muted">No IR remotes yet.</span>}
          </div>
          {selectedRemote && (
            <div className="flex flex-wrap items-center gap-2">
              <input aria-label="Rename remote" value={renameRemoteName} maxLength={64} onChange={(e) => setRenameRemoteName(e.target.value)} placeholder={selectedRemote.name} className={inputClass} />
              <button type="button" disabled={writesBlocked || !renameRemoteName.trim()} onClick={() => void renameRemote()} className="px-3 py-1 rounded-full bg-secondary text-ink hover:bg-secondary-hover text-xs">Rename remote</button>
              <button type="button" disabled={writesBlocked} onClick={() => void removeRemote(selectedRemote.id, selectedRemote.name)} className="px-3 py-1 rounded-full bg-error-bg text-error text-xs">Delete remote</button>
            </div>
          )}
        </section>

        <section aria-label="IR codes" className="space-y-2">
          <h3 className="text-xs font-semibold uppercase tracking-wide text-ink-muted">Saved codes {selectedRemote ? `— ${selectedRemote.name}` : ''}</h3>
          {codesLoading && (
            <div role="status" aria-busy="true" aria-label="Loading saved IR codes" className="space-y-2">
              <span className="sr-only">Loading codes…</span>
              {Array.from({ length: 3 }, (_, index) => (
                <div key={index} className="flex items-center gap-2 rounded-xl border border-border p-2">
                  <Skeleton className="h-3 w-24 rounded-full" />
                  <Skeleton className="h-2.5 w-16 rounded-full" />
                  <Skeleton className="ml-auto h-6 w-20 rounded-full" />
                </div>
              ))}
            </div>
          )}
          {selectedRemote && !codesLoading && codes.map((code) => (
            <div key={code.id} className="rounded-xl border border-border p-2 flex flex-wrap items-center gap-2">
              <span className="text-xs font-semibold">{code.commandName}</span>
              <span className="text-[10px] font-mono text-ink-muted">{code.encodingFormat}</span>
              <button type="button" disabled={writesBlocked || playbackPending} onClick={() => void playCode(code.id)} className="px-3 py-1 rounded-full bg-primary hover:bg-primary-hover text-on-primary text-xs">Press {code.commandName}</button>
              {renameCodeId === code.id ? (
                <>
                  <input aria-label="Rename code" value={renameCodeName} maxLength={64} onChange={(e) => setRenameCodeName(e.target.value)} className={inputClass} />
                  <button type="button" disabled={writesBlocked || !renameCodeName.trim()} onClick={() => void renameCode(code.id)} className="px-2 py-1 rounded-full bg-secondary text-ink hover:bg-secondary-hover text-xs">Save name</button>
                </>
              ) : (
                <button type="button" disabled={writesBlocked} onClick={() => { setRenameCodeId(code.id); setRenameCodeName(code.commandName); }} className="px-2 py-1 rounded-full bg-secondary text-ink hover:bg-secondary-hover text-xs">Rename code</button>
              )}
              <button type="button" disabled={writesBlocked} onClick={() => void removeCode(code.id, code.commandName)} className="px-2 py-1 rounded-full bg-error-bg text-error text-xs">Delete code</button>
            </div>
          ))}
          {selectedRemote && (
            <div className="flex flex-wrap gap-2">
              <input aria-label="Command name" value={newCodeName} maxLength={64} onChange={(e) => setNewCodeName(e.target.value)} placeholder="Command name" className={inputClass} />
              <input aria-label="Raw learned code" value={newRawCode} onChange={(e) => setNewRawCode(e.target.value)} placeholder="Learned report/base64" className={inputClass} />
              <label className="text-xs flex items-center gap-1 text-ink"><input type="checkbox" className="accent-accent" checked={overwrite} onChange={(e) => setOverwrite(e.target.checked)} />Overwrite</label>
              <button type="button" disabled={writesBlocked || !newCodeName.trim() || !newRawCode.trim()} onClick={() => void addCode()} className="px-3 py-1 rounded-full bg-secondary text-ink hover:bg-secondary-hover text-xs">Add code</button>
            </div>
          )}
          {(lastCommand || unresolvedPlayback) && (
            <div role="status" className="text-xs rounded-xl bg-surface-subtle p-2 flex flex-wrap items-center gap-2">
              <span>
                {lastCommand ? `Command ${lastCommand.id}: ${lastCommand.status}` : 'Playback outcome unknown'}
                {lastCommand?.errorCode ? ` · ${lastCommand.errorCode} (${lastCommand.errorKind ?? 'error'})` : ''}
                {lastCommand?.idempotentReplay ? ' · replay' : ''}
                {playbackPending ? ' · awaiting protocol result (no automatic resend)' : ''}
                {unresolvedPlayback ? ' · outcome unknown; Refresh status to reconcile (no automatic resend)' : ''}
              </span>
              {lastCommand && (
                <button type="button" disabled={busy || refreshingStatus} onClick={() => void refreshPlaybackStatus()} className="px-2 py-1 rounded-full bg-secondary text-ink hover:bg-secondary-hover text-xs">
                  {refreshingStatus ? 'Refreshing status…' : 'Refresh status'}
                </button>
              )}
              {unresolvedPlayback && (
                <button type="button" disabled={busy} onClick={acknowledgeUnknownPlayback} className="px-2 py-1 rounded-full bg-warning-bg text-warning text-xs">
                  Acknowledge unknown outcome
                </button>
              )}
            </div>
          )}
        </section>

        <section aria-label="IR library backup" className="space-y-2">
          <h3 className="text-xs font-semibold uppercase tracking-wide text-ink-muted">Backup &amp; restore library</h3>
          <div className="flex flex-wrap gap-2 items-center">
            <button type="button" disabled={busy || exportingLibrary} onClick={() => void exportLibrary()} className="px-3 py-1 rounded-full bg-secondary text-ink hover:bg-secondary-hover text-xs">
              {exportingLibrary ? 'Exporting library…' : 'Export library'}
            </button>
            {selectedRemote && (
              <button type="button" disabled={busy || exportingLibrary} onClick={() => void exportLibrary({ remotes: [selectedRemote.name] })} className="px-3 py-1 rounded-full bg-secondary text-ink hover:bg-secondary-hover text-xs">
                Export {selectedRemote.name}
              </button>
            )}
          </div>
          <div className="flex flex-wrap gap-2 items-center">
            <label className="text-xs flex items-center gap-2">
              <span>Import file</span>
              <input
                aria-label="Import IR library file"
                type="file"
                accept=".json,.ruangkit-ir.json,application/json"
                disabled={busy || importingLibrary}
                onChange={(event) => { void selectImportFile(event.target.files?.[0]); }}
                className="text-xs"
              />
            </label>
            <label className="text-xs flex items-center gap-2">
              <span>Conflict policy</span>
              <select
                aria-label="Import conflict policy"
                value={importMode}
                onChange={(event) => setImportMode(event.target.value as TuyaIrImportMode)}
                className={inputClass}
              >
                <option value="reject">Reject conflicts</option>
                <option value="skip">Skip existing</option>
                <option value="overwrite">Overwrite existing</option>
              </select>
            </label>
            <button
              type="button"
              disabled={busy || importingLibrary || !importBase64 || (importMode === 'reject' && Boolean(importPreview?.conflictCount))}
              onClick={() => void confirmImport()}
              className="px-3 py-1 rounded-full bg-primary hover:bg-primary-hover text-on-primary text-xs font-semibold"
            >
              {importingLibrary ? 'Importing…' : 'Confirm import'}
            </button>
          </div>
          {importFileName && <div className="text-[11px] text-ink-muted">Selected file: {importFileName}</div>}
          {importPreview && (
            <div aria-label="IR import preview" className="text-xs rounded-xl bg-surface-subtle p-2 space-y-1">
              <div>
                {importPreview.dryRun ? 'Preview' : 'Import summary'} ({importMode}): {importPreview.createdRemotes} new remotes,
                {' '}{importPreview.createdCommands} new commands, {importPreview.updatedCommands} overwrite, {importPreview.skippedCommands} skip,
                {' '}{importPreview.conflictCount} conflicts. No IR transmission or vendor request.
              </div>
              {importPreview.conflicts.length > 0 && (
                <ul className="list-disc pl-4">
                  {importPreview.conflicts.map((conflict, index) => (
                    <li key={`${conflict.remote}-${conflict.command ?? 'remote'}-${index}`}>
                      {conflict.kind}: {conflict.remote}{conflict.command ? ` / ${conflict.command}` : ''}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}
          {importFileError && <div role="alert" className="text-xs rounded-xl border border-error-border bg-error-bg text-error p-2">{importFileError}</div>}
          {importNotice && <div className="text-xs text-ink-muted">{importNotice}</div>}
        </section>

        <section aria-label="IR learning" className="space-y-2">
          <h3 className="text-xs font-semibold uppercase tracking-wide text-ink-muted">Learn a command</h3>
          <div className="flex flex-wrap gap-2">
            <input aria-label="Learn remote" value={learnRemote} maxLength={64} onChange={(e) => setLearnRemote(e.target.value)} placeholder="Remote" className={inputClass} />
            <input aria-label="Learn command" value={learnCommand} maxLength={64} onChange={(e) => setLearnCommand(e.target.value)} placeholder="Command" className={inputClass} />
            <input aria-label="Learn timeout seconds" type="number" min={5} max={120} value={learnTimeout} onChange={(e) => setLearnTimeout(Number(e.target.value))} className={`w-16 ${inputClass}`} />
            <button type="button" disabled={writesBlocked || !learnRemote.trim() || !learnCommand.trim()} onClick={() => void startLearn()} className="px-3 py-1 rounded-full bg-primary hover:bg-primary-hover text-on-primary text-xs font-semibold">Start learn</button>
          </div>
          {operation && (
            <div role="status" className="rounded-xl border border-border p-2 text-xs space-y-1">
              <div>Operation {operation.id}: <strong>{operation.state}</strong>{operation.errorCode ? ` · ${operation.errorCode}` : ''}</div>
              {operation.cleanupRequired && <div>Cleanup required for {operation.remoteName}.</div>}
              {activeOperation && <button type="button" disabled={busy} onClick={() => void cancelLearn()} className="px-3 py-1 rounded-full bg-error-bg text-error">Cancel learn</button>}
              {cleanupPending && <button type="button" disabled={busy} onClick={() => void remediate()} className="px-3 py-1 rounded-full bg-warning-bg text-warning">Retry cleanup</button>}
            </div>
          )}
        </section>
      </div>
    </div>
  );
};

async function learnTuyaIrLearn(
  token: string,
  coreId: string,
  payload: Parameters<typeof learnTuyaIrRequest>[2]
) {
  return learnTuyaIrRequest(token, coreId, payload);
}
