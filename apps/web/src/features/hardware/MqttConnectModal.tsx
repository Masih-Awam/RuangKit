import React, { useEffect, useRef, useState } from 'react';
import { Cloud, Eye, EyeOff, Lock, Server, User, X } from 'lucide-react';
import type { ActivityLog, CloudMqttBrokerState } from '@ruangkit/contracts';
import { validateBrokerUrl } from '../../shared/utils/secureUrls.ts';
import {
  COMMAND_PENDING_TIMEOUT_MS,
  type WsCommandResult,
  type WsConnectionStatus,
} from './types.ts';

type CloudMqttPayload = {
  brokerUrl: string;
  username?: string;
  password?: string;
  clearCredentials?: boolean;
  clientGroup?: string;
  useSharedSub?: boolean;
};

interface MqttConnectModalProps {
  open: boolean;
  cloudMqtt?: CloudMqttBrokerState;
  activityLogs?: readonly ActivityLog[];
  commandResult?: WsCommandResult | null;
  wsStatus?: WsConnectionStatus;
  onClose: () => void;
  onConfigureCloud: (payload: CloudMqttPayload) => string | undefined;
  onNotifyError: (title: string, message?: string) => void;
}

type SubmitFeedback =
  | { kind: 'idle' }
  | {
      kind: 'pending';
      payload: CloudMqttPayload;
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

export const MqttConnectModal: React.FC<MqttConnectModalProps> = ({
  open,
  cloudMqtt,
  activityLogs = [],
  commandResult = null,
  wsStatus = 'open',
  onClose,
  onConfigureCloud,
  onNotifyError,
}) => {
  const [cloudUrl, setCloudUrl] = useState('');
  const [cloudUser, setCloudUser] = useState('');
  const [cloudPass, setCloudPass] = useState('');
  const [clearCredentials, setClearCredentials] = useState(false);
  const [showPass, setShowPass] = useState(false);
  const [clientGroup, setClientGroup] = useState('ruangkit-cloud');
  const [useSharedSub, setUseSharedSub] = useState(true);
  const [error, setError] = useState('');
  const [submitState, setSubmitState] = useState<SubmitFeedback>({ kind: 'idle' });
  const initializedRef = useRef(false);
  const lastPayloadRef = useRef<CloudMqttPayload | null>(null);

  useEffect(() => {
    if (!open) {
      initializedRef.current = false;
      return;
    }
    if (initializedRef.current) return;
    initializedRef.current = true;
    lastPayloadRef.current = null;
    setCloudUrl(cloudMqtt?.brokerUrl || '');
    setClientGroup(cloudMqtt?.clientGroup || 'ruangkit-cloud');
    setUseSharedSub(cloudMqtt?.useSharedSub ?? true);
    setError('');
    setCloudPass('');
    setClearCredentials(false);
    setShowPass(false);
    setSubmitState({ kind: 'idle' });
  }, [open, cloudMqtt]);

  useEffect(() => {
    if (!open) return;
    setCloudUrl(cloudMqtt?.brokerUrl || '');
    setClientGroup(cloudMqtt?.clientGroup || 'ruangkit-cloud');
    setUseSharedSub(cloudMqtt?.useSharedSub ?? true);
  }, [open, cloudMqtt?.brokerUrl, cloudMqtt?.clientGroup, cloudMqtt?.useSharedSub]);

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
                'Request timed out before the server confirmed. Broker settings may not have been saved. Retry or refresh before trying again.',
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
              'Connection lost before the server confirmed the broker change. Reconnect and retry.',
            tone: 'error',
            canRetry: true,
          }
        : prev
    );
  }, [wsStatus]);

  useEffect(() => {
    if (!open || submitState.kind !== 'pending' || !commandResult) return;
    const pending = submitState;
    const matches =
      commandResult.seq > pending.prevResultSeq &&
      commandResult.action === 'cloud-mqtt:configure' &&
      (!pending.traceparent || commandResult.traceparent === pending.traceparent);
    if (!matches) return;

    if (!commandResult.ok) {
      setSubmitState({
        kind: 'saved',
        message:
          commandResult.problem?.detail ||
          commandResult.problem?.title ||
          'Server rejected broker settings.',
        tone: 'error',
        canRetry: true,
      });
      return;
    }

    const matchedLog = pending.traceparent
      ? activityLogs.find(
          (entry) =>
            entry.traceparent === pending.traceparent &&
            entry.deviceOrPlace === 'Cloud MQTT Broker'
        )
      : undefined;
    if (matchedLog) {
      if (matchedLog.badgeTone === 'red') {
        setSubmitState({
          kind: 'saved',
          message: matchedLog.statusLabel,
          tone: 'error',
          canRetry: true,
        });
        return;
      }
      if (matchedLog.badgeTone === 'yellow') {
        setSubmitState({
          kind: 'saved',
          message: `${matchedLog.statusLabel}. Broker config saved, but some Cores failed to sync.`,
          tone: 'warning',
          canRetry: false,
        });
        return;
      }
      if (cloudMqtt?.status === 'connected') {
        setSubmitState({
          kind: 'saved',
          message: 'Broker connected.',
          tone: 'success',
          canRetry: false,
        });
        return;
      }
      const liveStatus = cloudMqtt?.status || 'unconfigured';
      setSubmitState({
        kind: 'saved',
        message: `Settings saved (${matchedLog.statusLabel}). Live status: ${liveStatus}.`,
        tone: 'success',
        canRetry: false,
      });
      return;
    }

    if (cloudMqtt?.status === 'error') {
      setSubmitState({
        kind: 'saved',
        message: cloudMqtt.error || 'Broker error.',
        tone: 'error',
        canRetry: true,
      });
      return;
    }
    const liveStatus = cloudMqtt?.status || 'unconfigured';
    setSubmitState({
      kind: 'saved',
      message:
        liveStatus === 'connected'
          ? 'Broker connected.'
          : `Settings saved. Live status: ${liveStatus}.`,
      tone: 'success',
      canRetry: false,
    });
  }, [activityLogs, cloudMqtt?.error, cloudMqtt?.status, commandResult, open, submitState]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  if (!open) return null;

  const submitPayload = (payload: CloudMqttPayload) => {
    lastPayloadRef.current = payload;
    if (wsStatus !== 'open') {
      setSubmitState({
        kind: 'saved',
        message: 'Not connected to server. Reconnect before saving broker settings, then retry.',
        tone: 'error',
        canRetry: true,
      });
      return;
    }
    const prevResultSeq = commandResult?.seq ?? 0;
    const traceparent = onConfigureCloud(payload);
    setSubmitState({
      kind: 'pending',
      payload,
      traceparent,
      prevResultSeq,
      submittedAt: Date.now(),
    });
  };

  const retryLastPayload = () => {
    if (lastPayloadRef.current) submitPayload(lastPayloadRef.current);
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (submitState.kind === 'pending') return;
    const clean = cloudUrl.trim();
    if (!clean) {
      setError('Cloud Broker URL required.');
      onNotifyError('Invalid Broker', 'Cloud Broker URL required.');
      return;
    }
    const validation = validateBrokerUrl(clean);
    if (!validation.valid) {
      const msg = validation.message;
      setError(msg);
      onNotifyError('Invalid Broker', msg);
      return;
    }
    if (!validation.secure && !window.confirm('This broker uses a cleartext connection. Your broker credentials and commands may be observed on the network. Continue?')) {
      return;
    }
    setError('');
    submitPayload({
      brokerUrl: validation.url,
      username: clearCredentials ? undefined : cloudUser.trim() || undefined,
      password: clearCredentials ? undefined : cloudPass || undefined,
      ...(clearCredentials ? { clearCredentials: true } : {}),
      clientGroup: clientGroup.trim() || 'ruangkit-cloud',
      useSharedSub,
    });
    setCloudPass('');
    setClearCredentials(false);
  };

  const brokerValidation = cloudUrl.trim() ? validateBrokerUrl(cloudUrl) : null;

  return (
    <div
      className="fixed inset-0 z-50 bg-overlay backdrop-blur-xs flex items-center justify-center p-3 sm:p-4 overflow-y-auto"
      role="dialog"
      aria-modal="true"
      aria-label="Connect Cloud MQTT Broker"
      onClick={onClose}
    >
      <form
        onSubmit={handleSubmit}
        noValidate
        className="bg-surface rounded-[24px] sm:rounded-[26px] shadow-modal w-full max-w-md max-h-[calc(100dvh-1.5rem)] sm:max-h-[calc(100dvh-2rem)] flex flex-col overflow-hidden overscroll-contain border border-border"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between gap-3 px-5 sm:px-6 pt-5 pb-3.5 shrink-0 border-b border-border">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-9 h-9 rounded-full bg-success-bg text-success flex items-center justify-center shrink-0">
              <Cloud className="w-4 h-4" />
            </div>
            <div className="min-w-0">
              <h2 className="text-base font-semibold text-ink truncate">
                Cloud Broker
              </h2>
              <p className="text-[11px] text-ink-muted font-mono truncate">
                {cloudMqtt?.status || 'unconfigured'} · RuangKit Cloud ↔ Core
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="w-8 h-8 rounded-full bg-secondary text-ink flex items-center justify-center shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="flex-auto min-h-0 overflow-y-auto overscroll-contain px-5 sm:px-6 py-4 space-y-3">
          <div>
            <label htmlFor="mqtt-url" className="block text-xs font-semibold text-ink mb-1">
              Cloud Broker URL
            </label>
            <div className="relative">
              <Server className="w-4 h-4 text-ink-muted absolute left-3.5 top-1/2 -translate-y-1/2" />
              <input
                id="mqtt-url"
                type="text"
                aria-invalid={Boolean(error)}
                value={cloudUrl}
                onChange={(e) => setCloudUrl(e.target.value)}
                placeholder="mqtts://broker.yourdomain.com:8883"
                className={`w-full pl-10 pr-3 py-2.5 rounded-2xl bg-surface-subtle border text-xs font-mono text-ink ${
                  error ? 'border-error' : 'border-border-strong'
                }`}
              />
            </div>
            <div className="mt-1.5 flex flex-wrap gap-1.5">
              {(
                [
                  { label: 'mqtts:// :8883', value: 'mqtts://broker.example.com:8883' },
                  { label: 'wss:// :8084/mqtt', value: 'wss://broker.example.com:8084/mqtt' },
                ] as const
              ).map((preset) => (
                <button
                  key={preset.label}
                  type="button"
                  onClick={() => {
                    if (!cloudUrl.trim()) setCloudUrl(preset.value);
                  }}
                  className="px-2 py-0.5 rounded-full bg-secondary text-[10px] font-mono text-ink-muted hover:text-ink"
                >
                  {preset.label}
                </button>
              ))}
            </div>
            {error && (
              <p role="alert" className="mt-1 text-[11px] text-error font-medium">
                {error}
              </p>
            )}
            {brokerValidation?.valid && !brokerValidation.secure && (
              <p role="note" className="mt-1 text-[11px] text-warning font-medium">
                Cleartext MQTT/WebSocket is not encrypted. Use mqtts:// or wss:// when possible.
              </p>
            )}
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            <div>
              <label htmlFor="mqtt-user" className="block text-xs font-semibold text-ink mb-1">
                Username
              </label>
              <div className="relative">
                <User className="w-3.5 h-3.5 text-ink-muted absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  id="mqtt-user"
                  type="text"
                  disabled={clearCredentials}
                  value={cloudUser}
                  onChange={(e) => setCloudUser(e.target.value)}
                  placeholder="username"
                  className="w-full pl-9 pr-3 py-2.5 rounded-2xl bg-surface-subtle border border-border-strong text-xs text-ink disabled:opacity-45"
                />
              </div>
            </div>

            <div>
              <label htmlFor="mqtt-pass" className="block text-xs font-semibold text-ink mb-1">
                Password
              </label>
              <div className="relative">
                <Lock className="w-3.5 h-3.5 text-ink-muted absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  id="mqtt-pass"
                  type={showPass ? 'text' : 'password'}
                  disabled={clearCredentials}
                  value={cloudPass}
                  onChange={(e) => setCloudPass(e.target.value)}
                  placeholder="••••••"
                  className="w-full pl-9 pr-9 py-2.5 rounded-2xl bg-surface-subtle border border-border-strong text-xs text-ink disabled:opacity-45"
                />
                <button
                  type="button"
                  disabled={clearCredentials}
                  onClick={() => setShowPass((prev) => !prev)}
                  aria-label={showPass ? 'Hide password' : 'Show password'}
                  aria-pressed={showPass}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 rounded-full text-ink-muted hover:text-ink transition-colors disabled:opacity-40"
                >
                  {showPass ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                </button>
              </div>
            </div>
          </div>

          <div className="rounded-2xl bg-surface-subtle p-3 space-y-2">
            {cloudMqtt?.usernameSet && (
              <>
                <p className="text-[11px] text-ink-muted">
                  Leave blank on the same broker host to keep saved credentials. Changing broker
                  hosts never copies saved credentials automatically.
                </p>
                <label className="flex items-center gap-2 text-[11px] font-medium text-error cursor-pointer">
                  <input
                    type="checkbox"
                    checked={clearCredentials}
                    onChange={(e) => setClearCredentials(e.target.checked)}
                    className="accent-error shrink-0"
                  />
                  <span>Clear saved credentials</span>
                </label>
              </>
            )}
            <details>
              <summary className="cursor-pointer text-[11px] font-semibold text-ink-muted hover:text-ink select-none">
                Advanced settings
              </summary>
              <div className="mt-2.5 space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <label htmlFor="cloud-group" className="text-[11px] font-semibold text-ink-muted">
                    $share Group
                  </label>
                  <input
                    id="cloud-group"
                    type="text"
                    value={clientGroup}
                    onChange={(e) => setClientGroup(e.target.value)}
                    className="w-full sm:w-36 px-2.5 py-1 rounded-xl bg-surface border border-border-strong text-[11px] font-mono text-ink"
                  />
                </div>
                <label className="flex items-center justify-between gap-2 text-[11px] text-ink-muted cursor-pointer">
                  <span>MQTT 5.0 Shared Subscription</span>
                  <input
                    type="checkbox"
                    checked={useSharedSub}
                    onChange={(e) => setUseSharedSub(e.target.checked)}
                    className="accent-accent shrink-0"
                  />
                </label>
              </div>
            </details>
            {cloudMqtt && cloudMqtt.connectedCoreKeys.length > 0 && (
              <div className="text-[10px] font-mono text-accent">
                Online Cores: {cloudMqtt.connectedCoreKeys.length}
              </div>
            )}
            <p className="text-[10px] text-ink-muted">
              Saving updates broker settings; connection status reflects live broker state.
            </p>
          </div>

          {submitState.kind === 'pending' && (
            <p
              role="status"
              className="rounded-xl bg-secondary px-3 py-2 text-xs text-ink font-medium"
            >
              Saving broker settings… Waiting for server response.
            </p>
          )}
          {submitState.kind === 'saved' && (
            <p
              role={submitState.tone === 'error' ? 'alert' : 'status'}
              className={`rounded-xl px-3 py-2 text-xs font-medium break-words ${
                submitState.tone === 'error'
                  ? 'bg-error-bg text-error'
                  : submitState.tone === 'warning'
                    ? 'bg-warning-bg text-warning'
                    : 'bg-success-bg text-success'
              }`}
            >
              {submitState.message}
            </p>
          )}

          {!error && submitState.kind === 'idle' && cloudMqtt?.error && (
            <p role="alert" className="text-xs text-error break-words">
              {cloudMqtt.error}
            </p>
          )}
        </div>

        <div className="px-5 sm:px-6 py-3.5 shrink-0 border-t border-border bg-surface flex items-center gap-2">
          <button
            type="submit"
            disabled={submitState.kind === 'pending'}
            className="flex-1 py-2.5 rounded-full bg-primary hover:bg-primary-hover text-on-primary text-xs font-semibold transition-colors disabled:opacity-50"
          >
            {submitState.kind === 'pending' ? 'Saving…' : 'Save Cloud Broker'}
          </button>
          {submitState.kind === 'saved' && submitState.canRetry && lastPayloadRef.current && (
            <button
              type="button"
              onClick={retryLastPayload}
              className="px-4 py-2.5 rounded-full bg-secondary hover:bg-secondary-hover text-ink text-xs font-semibold"
            >
              Retry
            </button>
          )}
          {submitState.kind === 'saved' && (
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2.5 rounded-full bg-secondary hover:bg-secondary-hover text-ink text-xs font-semibold"
            >
              Done
            </button>
          )}
        </div>
      </form>
    </div>
  );
};
