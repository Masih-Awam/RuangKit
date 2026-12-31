import React, { useEffect, useRef, useState } from 'react';
import { Eye, EyeOff, RefreshCw, Server, Trash2, X } from 'lucide-react';
import type { ActivityLog, CoreNode } from '@ruangkit/contracts';
import { validateCoreUrl } from '../../shared/utils/secureUrls.ts';
import {
  COMMAND_PENDING_TIMEOUT_MS,
  type WsCommandResult,
  type WsConnectionStatus,
} from './types.ts';

type CoreAddPayload = {
  name: string;
  url?: string;
  token?: string;
  coreKey?: string;
  transportMode: 'http' | 'cloud-mqtt' | 'hybrid';
};

type CoreConfigurePayload = {
  coreId?: string;
  name?: string;
  url?: string;
  token?: string;
  coreKey?: string;
  transportMode: 'http' | 'cloud-mqtt' | 'hybrid';
};

type CoreRequest =
  | { mode: 'add'; payload: CoreAddPayload }
  | { mode: 'edit'; payload: CoreConfigurePayload };

interface CoreConnectModalProps {
  open: boolean;
  mode: 'add' | 'edit';
  coreNode?: CoreNode;
  cores?: readonly CoreNode[];
  /** Kept for compatibility; state updates from unrelated activity logs never resolve a pending submit. */
  activityLogs?: readonly ActivityLog[];
  commandResult?: WsCommandResult | null;
  wsStatus?: WsConnectionStatus;
  canRemove: boolean;
  onClose: () => void;
  onAdd: (payload: CoreAddPayload) => string | undefined;
  onConfigure: (payload: CoreConfigurePayload) => string | undefined;
  onSync: (coreId?: string) => void;
  onRemove: (coreId: string) => void;
  onNotifyError: (title: string, message?: string) => void;
}

type CoreSubmitFeedback =
  | { kind: 'idle' }
  | {
      kind: 'pending';
      request: CoreRequest;
      targetName: string;
      targetCoreId?: string;
      prevCoreIds: string[];
      traceparent?: string;
      prevResultSeq: number;
      submittedAt: number;
    }
  | {
      kind: 'saved';
      message: string;
      tone: 'success' | 'warning' | 'error';
      canRetry: boolean;
    };

export const CoreConnectModal: React.FC<CoreConnectModalProps> = ({
  open,
  mode,
  coreNode,
  cores = [],
  commandResult = null,
  wsStatus = 'open',
  canRemove,
  onClose,
  onAdd,
  onConfigure,
  onSync,
  onRemove,
  onNotifyError,
}) => {
  const [name, setName] = useState('');
  const [url, setUrl] = useState('');
  const [token, setToken] = useState('');
  const [coreKey, setCoreKey] = useState('');
  const [selectedTransport, setSelectedTransport] = useState<'http' | 'cloud-mqtt' | 'hybrid'>('http');
  const [transportTouched, setTransportTouched] = useState(false);
  const [showToken, setShowToken] = useState(false);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [submitState, setSubmitState] = useState<CoreSubmitFeedback>({ kind: 'idle' });
  const initKeyRef = useRef<string | null>(null);
  const lastRequestRef = useRef<CoreRequest | null>(null);

  useEffect(() => {
    if (!open) {
      initKeyRef.current = null;
      return;
    }
    const initKey = mode === 'add' ? 'add' : `edit:${coreNode?.id ?? ''}`;
    if (initKeyRef.current === initKey) return;
    initKeyRef.current = initKey;
    lastRequestRef.current = null;
    setFieldErrors({});
    setShowToken(false);
    setTransportTouched(false);
    setSubmitState({ kind: 'idle' });
    if (mode === 'add') {
      setName('');
      setUrl('');
      setToken('');
      setCoreKey('');
      setSelectedTransport('http');
    } else if (coreNode) {
      setName(coreNode.name);
      setUrl(coreNode.urlSet && coreNode.urlDisplay ? coreNode.urlDisplay : '');
      setToken('');
      setCoreKey(coreNode.coreKey || '');
      setSelectedTransport(coreNode.transportMode);
    }
  }, [open, mode, coreNode]);

  const pendingSubmittedAt =
    submitState.kind === 'pending' ? submitState.submittedAt : null;

  useEffect(() => {
    if (pendingSubmittedAt === null) return;
    const timer = window.setTimeout(() => {
      setSubmitState((prev) =>
        prev.kind === 'pending' && prev.submittedAt === pendingSubmittedAt
          ? {
              kind: 'saved',
              message:
                'Request timed out before the server confirmed. The Core change may not have been applied. Retry or refresh before trying again.',
              tone: 'error',
              canRetry: true,
            }
          : prev
      );
    }, COMMAND_PENDING_TIMEOUT_MS);
    return () => window.clearTimeout(timer);
  }, [pendingSubmittedAt]);

  useEffect(() => {
    if (wsStatus === 'open') return;
    setSubmitState((prev) =>
      prev.kind === 'pending'
        ? {
            kind: 'saved',
            message:
              'Connection lost before the server confirmed the Core change. Reconnect and retry.',
            tone: 'error',
            canRetry: true,
          }
        : prev
    );
  }, [wsStatus]);

  useEffect(() => {
    if (!open || submitState.kind !== 'pending' || !commandResult) return;
    const pending = submitState;
    const expectedAction = pending.request.mode === 'add' ? 'core:add' : 'core:configure';
    const matches =
      commandResult.seq > pending.prevResultSeq &&
      commandResult.action === expectedAction &&
      (!pending.traceparent || commandResult.traceparent === pending.traceparent);
    if (!matches) return;

    if (!commandResult.ok) {
      setSubmitState({
        kind: 'saved',
        message:
          commandResult.problem?.detail ||
          commandResult.problem?.title ||
          'Server rejected the Core change.',
        tone: 'error',
        canRetry: true,
      });
      return;
    }

    if (pending.request.mode === 'add') {
      const added = cores.find(
        (item) => !pending.prevCoreIds.includes(item.id) && item.name === pending.targetName
      );
      if (!added) {
        setSubmitState({
          kind: 'saved',
          message: `Unconfirmed: the server acknowledged the request, but the new Core "${pending.targetName}" was not found in workspace state.`,
          tone: 'warning',
          canRetry: true,
        });
        return;
      }
      if (added.error) {
        setSubmitState({ kind: 'saved', message: added.error, tone: 'error', canRetry: true });
        return;
      }
      setSubmitState({
        kind: 'saved',
        message:
          added.status === 'connected'
            ? `${added.name} connected.`
            : `Core added. Live status: ${added.status}.`,
        tone: 'success',
        canRetry: false,
      });
      return;
    }

    const updated = cores.find((item) => item.id === pending.targetCoreId);
    if (!updated) {
      setSubmitState({
        kind: 'saved',
        message: `Unconfirmed: the server acknowledged the update, but target Core "${pending.targetName}" is no longer in workspace state.`,
        tone: 'warning',
        canRetry: true,
      });
      return;
    }
    if (updated.error) {
      setSubmitState({ kind: 'saved', message: updated.error, tone: 'error', canRetry: true });
      return;
    }
    setSubmitState({
      kind: 'saved',
      message:
        updated.status === 'connected'
          ? `${updated.name} connected.`
          : `Settings saved. Live status: ${updated.status}.`,
      tone: 'success',
      canRetry: false,
    });
  }, [commandResult, cores, open, submitState]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  if (!open) return null;

  const derivedAddTransport: 'http' | 'cloud-mqtt' | 'hybrid' = transportTouched
    ? selectedTransport
    : coreKey.trim()
      ? (url.trim() ? 'hybrid' : 'cloud-mqtt')
      : 'http';

  const submitRequest = (request: CoreRequest) => {
    lastRequestRef.current = request;
    if (wsStatus !== 'open') {
      setSubmitState({
        kind: 'saved',
        message: 'Not connected to server. Reconnect before saving Core settings, then retry.',
        tone: 'error',
        canRetry: true,
      });
      return;
    }
    const prevCoreIds = cores.map((item) => item.id);
    const prevResultSeq = commandResult?.seq ?? 0;
    const traceparent =
      request.mode === 'add' ? onAdd(request.payload) : onConfigure(request.payload);
    setSubmitState({
      kind: 'pending',
      request,
      targetName:
        request.mode === 'add'
          ? request.payload.name
          : request.payload.name ?? coreNode?.name ?? '',
      targetCoreId:
        request.mode === 'edit' ? request.payload.coreId ?? coreNode?.id : undefined,
      prevCoreIds,
      traceparent,
      prevResultSeq,
      submittedAt: Date.now(),
    });
  };

  const retryLastRequest = () => {
    if (lastRequestRef.current) submitRequest(lastRequestRef.current);
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (submitState.kind === 'pending') return;
    const errs: Record<string, string> = {};
    const cleanName = name.trim();
    const cleanUrl = url.trim();
    const cleanToken = token.trim();
    const cleanCoreKey = coreKey.trim();
    const coreUrlValidation = cleanUrl ? validateCoreUrl(cleanUrl) : null;

    if ((mode === 'add' || cleanName.length > 0) && (cleanName.length < 2 || cleanName.length > 80)) {
      errs.name = 'Core name min 2 characters.';
    }

    const nextTransport = mode === 'edit'
      ? coreNode?.transportMode ?? 'http'
      : derivedAddTransport;
    if (nextTransport !== 'cloud-mqtt' && !cleanUrl) {
      errs.url = 'Core Domain URL required.';
    }
    if (cleanUrl && coreUrlValidation && !coreUrlValidation.valid) {
      errs.url = coreUrlValidation.message;
    }

    if (nextTransport !== 'cloud-mqtt' && cleanUrl && (mode === 'add' || !coreNode?.tokenSet) && !cleanToken) {
      errs.token = 'Bearer token required for Core Domain URL.';
    }

    if (Object.keys(errs).length > 0) {
      const first = Object.values(errs)[0];
      setFieldErrors(errs);
      onNotifyError('Invalid Core form', first);
      return;
    }

    if (coreUrlValidation?.valid && !coreUrlValidation.secure && !window.confirm(
      'This Core URL uses an unencrypted HTTP connection. Its bearer token and commands may be observed on the network. Continue?'
    )) {
      return;
    }

    setFieldErrors({});
    if (mode === 'add') {
      submitRequest({
        mode: 'add',
        payload: {
          name: cleanName,
          transportMode: nextTransport,
          url: coreUrlValidation?.valid ? coreUrlValidation.url : cleanUrl,
          token: cleanToken,
          coreKey: cleanCoreKey || undefined,
        },
      });
    } else if (coreNode) {
      submitRequest({
        mode: 'edit',
        payload: {
          coreId: coreNode.id,
          name: cleanName || undefined,
          transportMode: nextTransport,
          url: coreUrlValidation?.valid ? coreUrlValidation.url : cleanUrl,
          token: cleanToken || undefined,
          coreKey: cleanCoreKey || undefined,
        },
      });
    }
    setToken('');
  };

  const coreUrlValidation = url.trim() ? validateCoreUrl(url) : null;

  const modeLabel =
    coreNode?.transportMode === 'hybrid'
      ? 'Direct Core + Cloud MQTTS'
      : coreNode?.transportMode === 'cloud-mqtt'
        ? 'Cloud MQTTS'
        : 'Direct Core';

  return (
    <div
      className="fixed inset-0 z-50 bg-black/35 backdrop-blur-xs flex items-center justify-center p-3 sm:p-4 overflow-y-auto"
      role="dialog"
      aria-modal="true"
      aria-label={mode === 'add' ? 'Add RuangKitCore' : 'Configure RuangKitCore'}
      onClick={onClose}
    >
      <form
        onSubmit={handleSubmit}
        noValidate
        className="bg-white dark:bg-[#161E1A] rounded-[24px] sm:rounded-[26px] shadow-[0_24px_64px_rgba(16,28,18,0.28)] w-full max-w-md max-h-[calc(100dvh-1.5rem)] sm:max-h-[calc(100dvh-2rem)] flex flex-col overflow-hidden overscroll-contain border border-[#E3EAE4] dark:border-[#2A362F]"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between gap-3 px-5 sm:px-6 pt-5 pb-3.5 shrink-0 border-b border-[#E3EAE4] dark:border-[#2A362F]">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-9 h-9 rounded-full bg-[#E5F4DE] dark:bg-[#1E3317] text-[#457A20] dark:text-[#A3E635] flex items-center justify-center shrink-0">
              <Server className="w-4 h-4" />
            </div>
            <div className="min-w-0">
              <h2 className="text-base font-semibold text-[#142217] dark:text-[#EEF4EF] truncate">
                {mode === 'add' ? 'Add Core' : coreNode?.name || 'RuangKitCore'}
              </h2>
              {mode === 'edit' && coreNode ? (
                <p className="text-[11px] text-[#6C796F] dark:text-[#98A69B] font-mono truncate">
                  {modeLabel} · {coreNode.status}
                  {coreNode.latencyMs ? ` · ${coreNode.latencyMs}ms` : ''}
                  {coreNode.version ? ` · v${coreNode.version}` : ''}
                </p>
              ) : (
                <p className="text-[11px] text-[#6C796F] dark:text-[#98A69B] truncate">
                  Direct Core management · Auto-generated token
                </p>
              )}
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="w-8 h-8 rounded-full bg-[#EFF4F0] dark:bg-[#232F28] hover:bg-[#E1EAE2] dark:hover:bg-[#2C3831] text-[#142217] dark:text-[#EEF4EF] flex items-center justify-center shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="flex-auto min-h-0 overflow-y-auto overscroll-contain px-5 sm:px-6 py-4 space-y-3">
          <div>
            <label htmlFor="core-name" className="block text-xs font-semibold text-[#142217] dark:text-[#EEF4EF] mb-1">
              Name
            </label>
            <input
              id="core-name"
              type="text"
              aria-invalid={Boolean(fieldErrors.name)}
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Villa Core"
              className={`w-full px-3.5 py-2.5 rounded-2xl bg-[#F4F7F4] dark:bg-[#1E2822] border text-xs text-[#142217] dark:text-[#EEF4EF] ${
                fieldErrors.name ? 'border-[#D9482B]' : 'border-[#DCE5DD] dark:border-[#2A362F]'
              }`}
            />
            {fieldErrors.name && (
              <p role="alert" className="mt-1 text-[11px] text-[#D9482B] font-medium">
                {fieldErrors.name}
              </p>
            )}
          </div>

          {mode === 'add' && (
            <div className="space-y-2">
              <div className="grid grid-cols-3 gap-1.5" role="group" aria-label="Core transport mode">
                {(
                  [
                    { id: 'http', label: 'Direct HTTP(S)' },
                    { id: 'cloud-mqtt', label: 'Cloud MQTT' },
                    { id: 'hybrid', label: 'Hybrid' },
                  ] as const
                ).map((option) => {
                  const active = derivedAddTransport === option.id;
                  return (
                    <button
                      key={option.id}
                      type="button"
                      aria-pressed={active}
                      onClick={() => {
                        setSelectedTransport(option.id);
                        setTransportTouched(true);
                      }}
                      className={`px-2 py-1.5 rounded-full text-[11px] font-semibold transition-colors ${
                        active
                          ? 'bg-[#142217] dark:bg-[#A3E635] text-white dark:text-[#14260D]'
                          : 'bg-[#EFF4F0] dark:bg-[#232F28] text-[#556358] dark:text-[#98A69B]'
                      }`}
                    >
                      {option.label}
                    </button>
                  );
                })}
              </div>
              <p className="text-[11px] text-[#6C796F] dark:text-[#98A69B]">
                {derivedAddTransport === 'cloud-mqtt'
                  ? 'Requires a Core Key and a configured Cloud Broker.'
                  : derivedAddTransport === 'hybrid'
                    ? 'Requires Domain URL, Bearer Token, and Core Key.'
                    : 'Requires Domain URL and Bearer Token.'}
              </p>
            </div>
          )}

          <div>
            <label htmlFor="core-key" className="block text-xs font-semibold text-[#142217] dark:text-[#EEF4EF] mb-1">
              Core Key (optional)
            </label>
            <input
              id="core-key"
              type="text"
              value={coreKey}
              onChange={(e) => setCoreKey(e.target.value)}
              placeholder="core-..."
              className="w-full px-3.5 py-2.5 rounded-2xl bg-[#F4F7F4] dark:bg-[#1E2822] border border-[#DCE5DD] dark:border-[#2A362F] text-xs font-mono text-[#142217] dark:text-[#EEF4EF]"
            />
          </div>

          <div>
            <label htmlFor="core-url" className="block text-xs font-semibold text-[#142217] dark:text-[#EEF4EF] mb-1">
              Domain URL
            </label>
            <input
              id="core-url"
              type="url"
              aria-invalid={Boolean(fieldErrors.url)}
              value={url}
              onChange={(e) => setUrl(e.target.value)}
              placeholder="https://core.yourdomain.com"
              className={`w-full px-3.5 py-2.5 rounded-2xl bg-[#F4F7F4] dark:bg-[#1E2822] border text-xs font-mono text-[#142217] dark:text-[#EEF4EF] ${
                fieldErrors.url ? 'border-[#D9482B]' : 'border-[#DCE5DD] dark:border-[#2A362F]'
              }`}
            />
            {fieldErrors.url && (
              <p role="alert" className="mt-1 text-[11px] text-[#D9482B] font-medium">
                {fieldErrors.url}
              </p>
            )}
            {coreUrlValidation?.valid && !coreUrlValidation.secure && (
              <p role="note" className="mt-1 text-[11px] text-[#B45309] font-medium">
                HTTP is unencrypted. Use HTTPS when available; local Core connections may use HTTP.
              </p>
            )}
          </div>

          <div>
            <label htmlFor="core-token" className="block text-xs font-semibold text-[#142217] dark:text-[#EEF4EF] mb-1">
              Bearer Token
            </label>
            <div className="relative">
              <input
                id="core-token"
                type={showToken ? 'text' : 'password'}
                aria-invalid={Boolean(fieldErrors.token)}
                value={token}
                onChange={(e) => setToken(e.target.value)}
                placeholder={
                  mode === 'edit' && coreNode?.tokenSet
                    ? '•••••• (keep existing)'
                    : 'rkc_... (auto-generated on Core install)'
                }
                className={`w-full pl-3.5 pr-10 py-2.5 rounded-2xl bg-[#F4F7F4] dark:bg-[#1E2822] border text-xs font-mono text-[#142217] dark:text-[#EEF4EF] ${
                  fieldErrors.token ? 'border-[#D9482B]' : 'border-[#DCE5DD] dark:border-[#2A362F]'
                }`}
              />
              <button
                type="button"
                onClick={() => setShowToken((prev) => !prev)}
                aria-label={showToken ? 'Hide token' : 'Show token'}
                aria-pressed={showToken}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 rounded-full text-[#6C796F] hover:text-[#142217] dark:hover:text-white transition-colors"
              >
                {showToken ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
              </button>
            </div>
            <p className="mt-1.5 text-[11px] text-[#6C796F] dark:text-[#98A69B]">
              Auto-generated on Core setup. Check with{' '}
              <code className="font-mono text-[#142217] dark:text-[#EEF4EF]">
                ruangkit-core env get --reveal CORE_AUTH_TOKEN
              </code>
            </p>
            {fieldErrors.token && (
              <p role="alert" className="mt-1 text-[11px] text-[#D9482B] font-medium">
                {fieldErrors.token}
              </p>
            )}
          </div>

          {mode === 'edit' && coreNode && (
            <div className="rounded-2xl bg-[#F4F7F4] dark:bg-[#1E2822] px-3.5 py-2.5 text-[11px] font-mono text-[#556358] dark:text-[#98A69B]">
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-1.5 sm:gap-2">
                <span>Local: {coreNode.mqttStatus.status === 'connected' ? 'on' : 'off'}</span>
                <span className="sm:text-center">Tuya: {coreNode.tuyaStatus.localDevicesOnline}</span>
                <span className="sm:text-right">ZB: {coreNode.zigbeeOnline ? 'on' : 'off'}</span>
              </div>
            </div>
          )}

          {submitState.kind === 'pending' && (
            <p
              role="status"
              className="rounded-xl bg-[#EFF4F0] dark:bg-[#232F28] px-3 py-2 text-xs text-[#142217] dark:text-[#EEF4EF] font-medium"
            >
              Saving Core settings… Waiting for server response.
            </p>
          )}
          {submitState.kind === 'saved' && (
            <p
              role={submitState.tone === 'error' ? 'alert' : 'status'}
              className={`rounded-xl px-3 py-2 text-xs font-medium break-words ${
                submitState.tone === 'error'
                  ? 'bg-[#FDE8E4] dark:bg-[#3B1B16] text-[#C94127] dark:text-[#FCA5A5]'
                  : submitState.tone === 'warning'
                    ? 'bg-[#FFF6E8] dark:bg-[#261E12] text-[#8E5400] dark:text-[#FCD34D]'
                    : 'bg-[#E5F4DE] dark:bg-[#1E3317] text-[#457A20] dark:text-[#A3E635]'
              }`}
            >
              {submitState.message}
            </p>
          )}

          {mode === 'edit' && submitState.kind === 'idle' && coreNode?.error && (
            <p role="alert" className="text-xs text-[#D9482B] break-words">
              {coreNode.error}
            </p>
          )}
        </div>

        <div className="px-5 sm:px-6 py-3.5 shrink-0 border-t border-[#E3EAE4] dark:border-[#2A362F] bg-white dark:bg-[#161E1A] flex flex-wrap items-center gap-2">
          {mode === 'edit' && coreNode?.status === 'connected' && (
            <button
              type="button"
              onClick={() => onSync(coreNode.id)}
              className="px-3.5 py-2.5 rounded-full bg-[#EFF4F0] dark:bg-[#232F28] hover:bg-[#E1EAE2] text-[#142217] dark:text-[#EEF4EF] text-xs font-semibold inline-flex items-center gap-1.5"
            >
              <RefreshCw className="w-3.5 h-3.5" /> Sync
            </button>
          )}
          {mode === 'edit' && coreNode && canRemove && (
            <button
              type="button"
              onClick={() => {
                if (!window.confirm(`Remove ${coreNode.name}? This action cannot be undone.`)) return;
                onRemove(coreNode.id);
                onClose();
              }}
              aria-label="Remove Core"
              className="p-2.5 rounded-full bg-[#FDE8E4] dark:bg-[#3B1B16] text-[#C94127] dark:text-[#FCA5A5]"
            >
              <Trash2 className="w-3.5 h-3.5" />
            </button>
          )}
          <button
            type="submit"
            disabled={submitState.kind === 'pending'}
            className="flex-1 min-w-[120px] py-2.5 rounded-full bg-[#A3E635] hover:bg-[#94D82D] text-[#14260D] text-xs font-semibold transition-colors disabled:opacity-50"
          >
            {submitState.kind === 'pending'
              ? 'Saving…'
              : mode === 'add'
                ? 'Add Core'
                : 'Save Core'}
          </button>
          {submitState.kind === 'saved' && submitState.canRetry && lastRequestRef.current && (
            <button
              type="button"
              onClick={retryLastRequest}
              className="px-4 py-2.5 rounded-full bg-[#EFF4F0] dark:bg-[#232F28] text-[#142217] dark:text-[#EEF4EF] text-xs font-semibold"
            >
              Retry
            </button>
          )}
          {submitState.kind === 'saved' && (
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2.5 rounded-full bg-[#EFF4F0] dark:bg-[#232F28] text-[#142217] dark:text-[#EEF4EF] text-xs font-semibold"
            >
              Done
            </button>
          )}
        </div>
      </form>
    </div>
  );
};
