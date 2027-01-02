import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeft, SlidersHorizontal, X } from 'lucide-react';
import type {
  ClimateIrState,
  TuyaIrCode,
  TuyaIrCommandResponse,
  TuyaIrImportMode,
  TuyaIrImportSummary,
  TuyaIrLibraryDocument,
  TuyaIrOperation,
  TuyaIrRemote,
  TuyaIrRemoteType,
} from '@ruangkit/contracts';
import { TUYA_IR_PROFILE_WIFI_SYSTEM, isTuyaIrTerminalState, tuyaIrCleanupPending } from '@ruangkit/contracts';
import {
  ApiProblemError,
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
import { ModalDialog } from '../../shared/ui/ModalDialog.tsx';
import { TuyaIrAdvancedView } from './TuyaIrAdvancedView.tsx';
import { TuyaIrCopyView } from './TuyaIrCopyView.tsx';
import { TuyaIrLibraryView } from './TuyaIrLibraryView.tsx';
import { TuyaIrRemoteDetailView } from './TuyaIrRemoteDetailView.tsx';
import { TuyaIrSetupWizard, type IrWizardStep } from './TuyaIrSetupWizard.tsx';
import { arrayBufferToBase64, formatIrErrorText as errorText, isValidIrTarget as validIrTarget, makeIrRequestId as makeRequestId, type TuyaIrDeviceRef } from './tuyaIrModalHelpers.ts';

export type { TuyaIrDeviceRef };

interface TuyaIrModalProps {
  token: string | null;
  coreId: string;
  device: TuyaIrDeviceRef;
  allDevices?: readonly import('@ruangkit/contracts').Device[];
  cores?: readonly import('@ruangkit/contracts').CoreNode[];
  onClose: () => void;
}

type ModalView = 'library' | 'wizard' | 'detail' | 'advanced' | 'copy';

export const TuyaIrModal: React.FC<TuyaIrModalProps> = ({ token, coreId, device, allDevices = [], cores = [], onClose }) => {
  const supported = validIrTarget(device, coreId) && Boolean(token);
  const [view, setView] = useState<ModalView>('library');
  const [wizardStep, setWizardStep] = useState<IrWizardStep>('type');
  const [wizardType, setWizardType] = useState<TuyaIrRemoteType>('ac');
  const [wizardName, setWizardName] = useState('');

  const [remotes, setRemotes] = useState<TuyaIrRemote[]>([]);
  const [selectedRemoteId, setSelectedRemoteId] = useState('');
  const [codes, setCodes] = useState<TuyaIrCode[]>([]);
  const [codeQuery, setCodeQuery] = useState('');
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

  const [renameRemoteName, setRenameRemoteName] = useState('');
  const [newCodeName, setNewCodeName] = useState('');
  const [newRawCode, setNewRawCode] = useState('');
  const [overwrite, setOverwrite] = useState(false);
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
    } catch (err) {
      if (mounted.current && seq === codeReadSeq.current) {
        setCodes([]);
        setError(errorText(err));
      }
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
      setWizardType(learned.remoteType === 'ac' ? 'ac' : 'generic');
      setWizardName(learned.name);
      await loadCodesFor(learned.id);
    }
  }, [loadCodesFor, loadRemotes]);

  useEffect(() => {
    if (!supported || !token) return;
    let cancelled = false;
    void run(async () => {
      let loadedRemotes: TuyaIrRemote[] = [];
      try {
        loadedRemotes = await loadRemotes();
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
        const match = loadedRemotes.find((r) => r.name === restored.remoteName);
        if (match) {
          setSelectedRemoteId(match.id);
          setWizardType(match.remoteType === 'ac' ? 'ac' : 'generic');
        } else if (restored.climateState) {
          setWizardType('ac');
        }
        setWizardName(restored.remoteName);
        setWizardStep('learn');
        setView('wizard');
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

  const createRemoteAndContinue = () => run(async () => {
    if (!token || writesBlocked || !wizardName.trim()) return;
    const created = await createTuyaIrRemoteRequest(
      token,
      coreId,
      device.id,
      wizardName.trim(),
      undefined,
      wizardType
    );
    await loadRemotes(created.name);
    setSelectedRemoteId(created.id);
    setOperation(null);
    setWizardStep('learn');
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
    setView('library');
  });

  const addManualCode = () => run(async () => {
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
      if (!mounted.current || seq === importReadSeq.current) {
        setImportBase64(encoded);
        setImportPreview(preview);
      }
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

  const startGenericLearn = (commandName: string, replaceExisting: boolean) => run(async () => {
    const targetRemote = selectedRemote?.name || wizardName.trim();
    if (!token || writesBlocked || !targetRemote || !commandName) return;
    const started = await learnTuyaIrRequest(token, coreId, {
      deviceId: device.id,
      remote: targetRemote,
      command: commandName,
      timeoutSeconds: 30,
      overwrite: replaceExisting,
      requestId: makeRequestId('learn'),
    });
    setOperation(started);
    if (isTuyaIrTerminalState(started.state) && started.state === 'completed') {
      await refreshAfterLearn(started.remoteName);
    }
  });

  const startAcLearn = (commandName: string, climateState: ClimateIrState, replaceExisting: boolean) =>
    run(async () => {
      const targetRemote = selectedRemote?.name || wizardName.trim();
      if (!token || writesBlocked || !targetRemote || !commandName) return;
      const started = await learnTuyaIrRequest(token, coreId, {
        deviceId: device.id,
        remote: targetRemote,
        command: commandName,
        climateState,
        timeoutSeconds: 30,
        overwrite: replaceExisting,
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
      <ModalDialog open onClose={onClose} ariaLabel="Tuya Local IR">
        <div className="w-full max-w-xl p-5 sm:p-6 space-y-3 rounded-[24px] sm:rounded-[26px] border border-border bg-surface shadow-modal">
          <h2 className="text-base font-semibold text-ink">IR Remotes — {device.name}</h2>
          <div role="alert" className="text-xs rounded-xl border border-error-border bg-error-bg text-error p-3">
            Local IR unavailable: this device needs a synchronized canonical Core device ID, the exact verified Local IR profile
            ({TUYA_IR_PROFILE_WIFI_SYSTEM}), an explicit Local adapter source and Core owner session. No IR request was sent.
          </div>
          <button type="button" onClick={onClose} className="px-3.5 py-1.5 rounded-full bg-secondary text-ink hover:bg-secondary-hover text-xs font-semibold">Close</button>
        </div>
      </ModalDialog>
    );
  }
  return (
    <ModalDialog open onClose={onClose} ariaLabel="Tuya Local IR">
      <div className="w-full max-w-2xl max-h-[90dvh] flex flex-col rounded-[24px] sm:rounded-[26px] border border-border bg-surface shadow-modal overflow-hidden">
        <div className="flex items-center justify-between gap-3 px-5 sm:px-6 py-4 border-b border-border shrink-0">
          <div className="flex items-center gap-2.5 min-w-0">
            {view !== 'library' && (
              <button type="button" aria-label="Back to Remote Library" onClick={() => setView('library')} className="w-8 h-8 rounded-full bg-secondary hover:bg-secondary-hover text-ink flex items-center justify-center shrink-0">
                <ArrowLeft className="w-4 h-4" />
              </button>
            )}
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <h2 className="text-sm sm:text-base font-semibold text-ink truncate">IR Remotes — {device.name}</h2>
                <span className={`px-2 py-0.5 rounded-full text-[10px] font-semibold shrink-0 ${offline ? 'bg-warning-bg text-warning' : 'bg-success-bg text-success'}`}>{offline ? 'Offline' : 'Ready'}</span>
              </div>
              <p className="text-[11px] text-ink-muted truncate">
                {view === 'library'
                  ? 'Manage and teach local infrared remotes'
                  : view === 'wizard'
                    ? 'Guided remote setup & learning'
                    : view === 'detail'
                      ? 'Learned controls & playback'
                      : 'Backup, raw codes & diagnostics'}
              </p>
            </div>
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              aria-label="Advanced IR settings"
              onClick={() => setView((v) => (v === 'advanced' ? 'library' : 'advanced'))}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-semibold transition-colors ${
                view === 'advanced'
                  ? 'bg-selected border border-selected-border text-ink'
                  : 'bg-secondary hover:bg-secondary-hover text-ink'
              }`}
            >
              <SlidersHorizontal className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">Advanced</span>
            </button>
            <button
              type="button"
              aria-label="Close"
              onClick={onClose}
              className="w-8 h-8 rounded-full bg-secondary hover:bg-secondary-hover text-ink flex items-center justify-center"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        <div className="flex-auto min-h-0 overflow-y-auto px-5 sm:px-6 py-4 space-y-3">
          {offline && (
            <div role="alert" className="text-xs rounded-xl border border-warning-border bg-warning-bg p-3 text-warning">
              Device is offline; learning and playback are disabled. Cleanup remediation remains available in Advanced.
            </div>
          )}
          {loadError && <div role="alert" className="text-xs rounded-xl border border-warning-border bg-warning-bg p-3 text-warning">IR library refresh failed: {loadError}</div>}
          {error && <div role="alert" className="text-xs rounded-xl border border-error-border bg-error-bg text-error p-3">{error}</div>}
          {pollError && <div role="alert" className="text-xs rounded-xl border border-warning-border bg-warning-bg p-3 text-warning">Operation status refresh failed: {pollError}. Retrying…</div>}

          {view === 'library' && (
            <TuyaIrLibraryView
              deviceName={device.name}
              remotes={remotes}
              writesBlocked={writesBlocked}
              onSelectRemote={(remote) => {
                setSelectedRemoteId(remote.id);
                setView('detail');
              }}
              onStartAddRemote={() => {
                setSelectedRemoteId('');
                setWizardType('ac');
                setWizardName('');
                setOperation(null);
                setWizardStep('type');
                setView('wizard');
              }}
              onStartCopyRemote={allDevices.length > 1 ? () => setView('copy') : undefined}
              onLearnMoreForRemote={(remote) => {
                setSelectedRemoteId(remote.id);
                setWizardType(remote.remoteType === 'ac' ? 'ac' : 'generic');
                setWizardName(remote.name);
                setOperation(null);
                setWizardStep('learn');
                setView('wizard');
              }}
            />
          )}

          {view === 'copy' && token && (
            <TuyaIrCopyView
              token={token}
              targetDevice={device as import('@ruangkit/contracts').Device}
              targetCoreId={coreId}
              allDevices={allDevices}
              cores={cores}
              onBack={() => setView('library')}
              onCopied={() => {
                setView('library');
                void loadRemotes();
              }}
            />
          )}

          {view === 'wizard' && (
            <TuyaIrSetupWizard
              deviceName={device.name}
              step={wizardStep}
              setStep={setWizardStep}
              remoteType={wizardType}
              setRemoteType={setWizardType}
              remoteName={wizardName}
              setRemoteName={setWizardName}
              activeRemote={selectedRemote}
              codes={codes}
              codesLoading={codesLoading}
              writesBlocked={writesBlocked}
              busy={busy}
              operation={operation}
              activeOperation={activeOperation}
              cleanupPending={cleanupPending}
              onCreateRemoteAndContinue={createRemoteAndContinue}
              onStartGenericLearn={startGenericLearn}
              onStartAcLearn={startAcLearn}
              onCancelLearn={cancelLearn}
              onRemediate={remediate}
              onOpenRemote={(remote) => {
                setSelectedRemoteId(remote.id);
                setView('detail');
              }}
              onBackToLibrary={() => setView('library')}
            />
          )}

          {view === 'detail' && selectedRemote && (
            <TuyaIrRemoteDetailView
              remote={selectedRemote}
              codes={codes}
              codesLoading={codesLoading}
              codeQuery={codeQuery}
              setCodeQuery={setCodeQuery}
              writesBlocked={writesBlocked}
              playbackPending={playbackPending}
              busy={busy}
              refreshingStatus={refreshingStatus}
              lastCommand={lastCommand}
              unresolvedPlayback={unresolvedPlayback}
              renameRemoteName={renameRemoteName}
              setRenameRemoteName={setRenameRemoteName}
              renameCodeId={renameCodeId}
              renameCodeName={renameCodeName}
              setRenameCodeId={setRenameCodeId}
              setRenameCodeName={setRenameCodeName}
              onRenameRemote={renameRemote}
              onDeleteRemote={() => removeRemote(selectedRemote.id, selectedRemote.name)}
              onPlayCode={playCode}
              onRenameCode={renameCode}
              onRemoveCode={removeCode}
              onRefreshPlaybackStatus={refreshPlaybackStatus}
              onAcknowledgeUnknownPlayback={acknowledgeUnknownPlayback}
              onLearnMore={() => {
                setWizardType(selectedRemote.remoteType === 'ac' ? 'ac' : 'generic');
                setWizardName(selectedRemote.name);
                setOperation(null);
                setWizardStep('learn');
                setView('wizard');
              }}
            />
          )}

          {view === 'advanced' && (
            <TuyaIrAdvancedView
              deviceId={device.id}
              coreId={coreId}
              busy={busy}
              writesBlocked={writesBlocked}
              exportingLibrary={exportingLibrary}
              importingLibrary={importingLibrary}
              selectedRemote={selectedRemote}
              importMode={importMode}
              setImportMode={setImportMode}
              importBase64={importBase64}
              importFileName={importFileName}
              importPreview={importPreview}
              importFileError={importFileError}
              importNotice={importNotice}
              newCodeName={newCodeName}
              setNewCodeName={setNewCodeName}
              newRawCode={newRawCode}
              setNewRawCode={setNewRawCode}
              overwrite={overwrite}
              setOverwrite={setOverwrite}
              operation={operation}
              cleanupPending={cleanupPending}
              lastCommand={lastCommand}
              exportLibrary={exportLibrary}
              selectImportFile={selectImportFile}
              confirmImport={confirmImport}
              addManualCode={addManualCode}
              onRemediate={remediate}
            />
          )}
        </div>
      </div>
    </ModalDialog>
  );
};
