import React, { useCallback, useEffect, useMemo, useState } from 'react';
import type {
  TuyaIrCode,
  TuyaIrCommandResponse,
  TuyaIrOperation,
  TuyaIrRemote,
} from '@ruangkit/contracts';
import { TUYA_IR_PROFILE_WIFI_SYSTEM, isTuyaIrTerminalState, tuyaIrCleanupPending } from '@ruangkit/contracts';
import { ApiProblemError } from '../../shared/infrastructure/authClient.ts';
import {
  cancelTuyaIrOperationRequest,
  createTuyaIrCodeRequest,
  createTuyaIrRemoteRequest,
  deleteTuyaIrCodeRequest,
  deleteTuyaIrRemoteRequest,
  getTuyaIrOperationRequest,
  learnTuyaIrRequest,
  listTuyaIrCodesRequest,
  listTuyaIrRemotesRequest,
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
}

interface TuyaIrModalProps {
  token: string | null;
  coreId: string;
  device: TuyaIrDeviceRef;
  onClose: () => void;
}

function errorText(err: unknown): string {
  if (err instanceof ApiProblemError) {
    return `${err.problem.title}: ${err.problem.detail}${err.problem.traceId ? ` (trace ${err.problem.traceId})` : ''}`;
  }
  return err instanceof Error ? err.message : 'Tuya IR request failed';
}

function makeRequestId(prefix: string): string {
  const random = typeof crypto !== 'undefined' && 'randomUUID' in crypto
    ? crypto.randomUUID().replace(/-/g, '')
    : `${Date.now()}${Math.floor(Math.random() * 1_000_000)}`;
  return `${prefix}_${random}`.slice(0, 120);
}

export const TuyaIrModal: React.FC<TuyaIrModalProps> = ({ token, coreId, device, onClose }) => {
  const [remotes, setRemotes] = useState<TuyaIrRemote[]>([]);
  const [selectedRemoteId, setSelectedRemoteId] = useState('');
  const [codes, setCodes] = useState<TuyaIrCode[]>([]);
  const [operation, setOperation] = useState<TuyaIrOperation | null>(null);
  const [lastCommand, setLastCommand] = useState<TuyaIrCommandResponse | null>(null);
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

  const selectedRemote = useMemo(
    () => remotes.find((remote) => remote.id === selectedRemoteId) ?? null,
    [remotes, selectedRemoteId]
  );

  const run = useCallback(async (action: () => Promise<void>) => {
    setError(null);
    setBusy(true);
    try {
      await action();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }, []);

  const loadRemotes = useCallback(async () => {
    if (!token) return;
    const response = await listTuyaIrRemotesRequest(token, coreId, device.id);
    setRemotes(response.remotes);
    setSelectedRemoteId((current) => {
      if (current && response.remotes.some((remote) => remote.id === current)) return current;
      return response.remotes[0]?.id ?? '';
    });
  }, [coreId, device.id, token]);

  const loadCodes = useCallback(async (remoteId: string) => {
    if (!token || !remoteId) {
      setCodes([]);
      return;
    }
    const response = await listTuyaIrCodesRequest(token, coreId, remoteId);
    setCodes(response.codes);
  }, [coreId, token]);

  useEffect(() => {
    void run(loadRemotes);
  }, [loadRemotes, run]);

  useEffect(() => {
    void run(async () => loadCodes(selectedRemoteId));
  }, [loadCodes, selectedRemoteId, run]);

  useEffect(() => {
    if (!operation || isTuyaIrTerminalState(operation.state)) return;
    const timer = window.setTimeout(() => {
      if (!token) return;
      void getTuyaIrOperationRequest(token, coreId, operation.id)
        .then((updated) => setOperation(updated))
        .catch((err) => setError(errorText(err)));
    }, 400);
    return () => window.clearTimeout(timer);
  }, [coreId, operation, token]);

  const addRemote = () => run(async () => {
    if (!token || !newRemoteName.trim()) return;
    const created = await createTuyaIrRemoteRequest(token, coreId, device.id, newRemoteName.trim());
    setNewRemoteName('');
    await loadRemotes();
    setSelectedRemoteId(created.id);
  });

  const renameRemote = () => run(async () => {
    if (!token || !selectedRemote || !renameRemoteName.trim()) return;
    await renameTuyaIrRemoteRequest(token, coreId, selectedRemote.id, renameRemoteName.trim());
    setRenameRemoteName('');
    await loadRemotes();
  });

  const removeRemote = (remoteId: string) => run(async () => {
    if (!token) return;
    await deleteTuyaIrRemoteRequest(token, coreId, remoteId);
    await loadRemotes();
  });

  const addCode = () => run(async () => {
    if (!token || !selectedRemoteId || !newCodeName.trim() || !newRawCode.trim()) return;
    await createTuyaIrCodeRequest(token, coreId, selectedRemoteId, {
      commandName: newCodeName.trim(),
      rawCode: newRawCode.trim(),
      overwrite,
    });
    setNewCodeName('');
    setNewRawCode('');
    setOverwrite(false);
    await loadCodes(selectedRemoteId);
  });

  const renameCode = (codeId: string) => run(async () => {
    if (!token || !renameCodeName.trim()) return;
    await renameTuyaIrCodeRequest(token, coreId, codeId, renameCodeName.trim());
    setRenameCodeId('');
    setRenameCodeName('');
    await loadCodes(selectedRemoteId);
  });

  const removeCode = (codeId: string) => run(async () => {
    if (!token) return;
    await deleteTuyaIrCodeRequest(token, coreId, codeId);
    await loadCodes(selectedRemoteId);
  });

  const playCode = (codeId: string) => run(async () => {
    if (!token) return;
    const result = await sendTuyaIrCodeRequest(token, coreId, codeId, makeRequestId('ir'));
    setLastCommand(result);
  });

  const startLearn = () => run(async () => {
    if (!token || !learnRemote.trim() || !learnCommand.trim()) return;
    const started = await learnTuyaIrRequest(token, coreId, {
      deviceId: device.id,
      remote: learnRemote.trim(),
      command: learnCommand.trim(),
      timeoutSeconds: learnTimeout,
      overwrite,
      requestId: makeRequestId('learn'),
    });
    setOperation(started);
    if (isTuyaIrTerminalState(started.state)) {
      await loadRemotes();
    }
  });

  const cancelLearn = () => run(async () => {
    if (!token || !operation) return;
    setOperation(await cancelTuyaIrOperationRequest(token, coreId, operation.id));
  });

  const remediate = () => run(async () => {
    if (!token || !operation) return;
    setOperation(await remediateTuyaIrOperationRequest(token, coreId, operation.id));
  });

  const cleanupPending = operation ? tuyaIrCleanupPending(operation) : false;
  const activeOperation = operation && !isTuyaIrTerminalState(operation.state);

  return (
    <div role="dialog" aria-label="Tuya Local IR" className="fixed inset-0 z-50 bg-black/40 flex items-center justify-center p-4">
      <div className="rk-card w-full max-w-2xl max-h-[90vh] overflow-auto p-5 space-y-4 bg-white dark:bg-[#161E1A]">
        <div className="flex items-start justify-between gap-3">
          <div>
            <h2 className="text-base font-semibold text-[#142217] dark:text-[#EEF4EF]">Tuya Local IR — {device.name}</h2>
            <p className="text-xs text-[#6C796F] dark:text-[#98A69B]">
              Local IR library ({TUYA_IR_PROFILE_WIFI_SYSTEM}); independent from Tuya Cloud credentials, inventory and commands.
            </p>
          </div>
          <button type="button" onClick={onClose} className="text-xs font-semibold px-2 py-1 rounded-full bg-[#EFF4F0] dark:bg-[#232F28]">Close</button>
        </div>

        {device.tuyaMode === 'cloud' && (
          <div role="alert" className="text-xs rounded-xl bg-[#FFF4E5] p-3">
            Cloud IR is not a Local IR profile. Select the independently enrolled Local device to manage IR remotes.
          </div>
        )}
        {error && <div role="alert" className="text-xs rounded-xl bg-[#FDECEA] text-[#8A1C12] p-3">{error}</div>}

        <section aria-label="IR remotes" className="space-y-2">
          <h3 className="text-xs font-semibold uppercase tracking-wide text-[#6C796F]">Remotes</h3>
          <div className="flex flex-wrap gap-2">
            <input aria-label="New remote name" value={newRemoteName} maxLength={64} onChange={(e) => setNewRemoteName(e.target.value)} placeholder="Remote name" className="rounded-xl border px-2 py-1 text-xs" />
            <button type="button" disabled={busy || !newRemoteName.trim()} onClick={() => void addRemote()} className="px-3 py-1 rounded-full bg-[#A3E635] text-xs font-semibold">Create remote</button>
          </div>
          <div className="flex flex-wrap gap-2">
            {remotes.map((remote) => (
              <button key={remote.id} type="button" onClick={() => setSelectedRemoteId(remote.id)} className={`px-3 py-1 rounded-full text-xs ${remote.id === selectedRemoteId ? 'bg-[#559129] text-white' : 'bg-[#EFF4F0] dark:bg-[#232F28]'}`}>
                {remote.name}
              </button>
            ))}
            {remotes.length === 0 && <span className="text-xs text-[#6C796F]">No IR remotes yet.</span>}
          </div>
          {selectedRemote && (
            <div className="flex flex-wrap items-center gap-2">
              <input aria-label="Rename remote" value={renameRemoteName} maxLength={64} onChange={(e) => setRenameRemoteName(e.target.value)} placeholder={selectedRemote.name} className="rounded-xl border px-2 py-1 text-xs" />
              <button type="button" disabled={busy || !renameRemoteName.trim()} onClick={() => void renameRemote()} className="px-3 py-1 rounded-full bg-[#EFF4F0] dark:bg-[#232F28] text-xs">Rename remote</button>
              <button type="button" disabled={busy} onClick={() => void removeRemote(selectedRemote.id)} className="px-3 py-1 rounded-full bg-[#FDECEA] text-[#8A1C12] text-xs">Delete remote</button>
            </div>
          )}
        </section>

        <section aria-label="IR codes" className="space-y-2">
          <h3 className="text-xs font-semibold uppercase tracking-wide text-[#6C796F]">Saved codes {selectedRemote ? `— ${selectedRemote.name}` : ''}</h3>
          {selectedRemote && codes.map((code) => (
            <div key={code.id} className="rounded-xl border p-2 flex flex-wrap items-center gap-2">
              <span className="text-xs font-semibold">{code.commandName}</span>
              <span className="text-[10px] font-mono text-[#6C796F]">{code.encodingFormat}</span>
              <button type="button" disabled={busy} onClick={() => void playCode(code.id)} className="px-3 py-1 rounded-full bg-[#142217] text-white text-xs">Press {code.commandName}</button>
              {renameCodeId === code.id ? (
                <>
                  <input aria-label="Rename code" value={renameCodeName} maxLength={64} onChange={(e) => setRenameCodeName(e.target.value)} className="rounded-xl border px-2 py-1 text-xs" />
                  <button type="button" disabled={busy || !renameCodeName.trim()} onClick={() => void renameCode(code.id)} className="px-2 py-1 rounded-full bg-[#EFF4F0] text-xs">Save name</button>
                </>
              ) : (
                <button type="button" disabled={busy} onClick={() => { setRenameCodeId(code.id); setRenameCodeName(code.commandName); }} className="px-2 py-1 rounded-full bg-[#EFF4F0] text-xs">Rename code</button>
              )}
              <button type="button" disabled={busy} onClick={() => void removeCode(code.id)} className="px-2 py-1 rounded-full bg-[#FDECEA] text-[#8A1C12] text-xs">Delete code</button>
            </div>
          ))}
          {selectedRemote && (
            <div className="flex flex-wrap gap-2">
              <input aria-label="Command name" value={newCodeName} maxLength={64} onChange={(e) => setNewCodeName(e.target.value)} placeholder="Command name" className="rounded-xl border px-2 py-1 text-xs" />
              <input aria-label="Raw learned code" value={newRawCode} onChange={(e) => setNewRawCode(e.target.value)} placeholder="Learned report/base64" className="rounded-xl border px-2 py-1 text-xs" />
              <label className="text-xs flex items-center gap-1"><input type="checkbox" checked={overwrite} onChange={(e) => setOverwrite(e.target.checked)} />Overwrite</label>
              <button type="button" disabled={busy || !newCodeName.trim() || !newRawCode.trim()} onClick={() => void addCode()} className="px-3 py-1 rounded-full bg-[#EFF4F0] dark:bg-[#232F28] text-xs">Add code</button>
            </div>
          )}
          {lastCommand && (
            <div role="status" className="text-xs rounded-xl bg-[#F4F7F4] p-2">
              Command {lastCommand.id}: {lastCommand.status}
              {lastCommand.errorCode ? ` · ${lastCommand.errorCode} (${lastCommand.errorKind ?? 'error'})` : ''}
              {lastCommand.idempotentReplay ? ' · replay' : ''}
            </div>
          )}
        </section>

        <section aria-label="IR learning" className="space-y-2">
          <h3 className="text-xs font-semibold uppercase tracking-wide text-[#6C796F]">Learn a command</h3>
          <div className="flex flex-wrap gap-2">
            <input aria-label="Learn remote" value={learnRemote} maxLength={64} onChange={(e) => setLearnRemote(e.target.value)} placeholder="Remote" className="rounded-xl border px-2 py-1 text-xs" />
            <input aria-label="Learn command" value={learnCommand} maxLength={64} onChange={(e) => setLearnCommand(e.target.value)} placeholder="Command" className="rounded-xl border px-2 py-1 text-xs" />
            <input aria-label="Learn timeout seconds" type="number" min={5} max={120} value={learnTimeout} onChange={(e) => setLearnTimeout(Number(e.target.value))} className="w-16 rounded-xl border px-2 py-1 text-xs" />
            <button type="button" disabled={busy || !learnRemote.trim() || !learnCommand.trim()} onClick={() => void startLearn()} className="px-3 py-1 rounded-full bg-[#A3E635] text-xs font-semibold">Start learn</button>
          </div>
          {operation && (
            <div role="status" className="rounded-xl border p-2 text-xs space-y-1">
              <div>Operation {operation.id}: <strong>{operation.state}</strong>{operation.errorCode ? ` · ${operation.errorCode}` : ''}</div>
              {operation.cleanupRequired && <div>Cleanup required for {operation.remoteName}.</div>}
              {activeOperation && <button type="button" disabled={busy} onClick={() => void cancelLearn()} className="px-3 py-1 rounded-full bg-[#FDECEA] text-[#8A1C12]">Cancel learn</button>}
              {cleanupPending && <button type="button" disabled={busy || device.tuyaMode === 'cloud'} onClick={() => void remediate()} className="px-3 py-1 rounded-full bg-[#FFF4E5]">Retry cleanup</button>}
            </div>
          )}
        </section>
      </div>
    </div>
  );
};
