import { useCallback, useEffect, useRef, useState } from 'react';
import type { ProblemDetail, WsClientAction } from '@ruangkit/contracts';
import {
  ApiProblemError,
  cancelNexusDeviceRequest,
  fetchWorkspacesRequest,
  logoutRequest,
  pollNexusDeviceRequest,
  refreshRequest,
  startNexusDeviceRequest,
  type NexusDeviceStartResponse,
} from '../shared/infrastructure/authClient.ts';
import { RuangKitWsClient, type WsConnectionStatus } from '../shared/infrastructure/wsClient.ts';
import type { ToastItem } from '../shared/ui/ToastContainer.tsx';
import type { AppState, AuthUser, WorkspaceInvitationInfo, WorkspaceSummary } from '@ruangkit/contracts';

import { SUCCESS_TOAST_MAP } from '../shared/session/toastMessages.ts';
import type { WsCommandResult } from '../features/hardware/types.ts';
import { useWorkspaceActions } from '../features/workspace/useWorkspaceActions.ts';
import { useCoreActions } from '../features/core/useCoreActions.ts';
import { useDeviceActions } from '../features/devices/useDeviceActions.ts';
import { useDashboardActions } from '../features/dashboard/useDashboardActions.ts';
import { useAutomationActions } from '../features/automations/useAutomationActions.ts';
import { useHardwareActions } from '../features/hardware/useHardwareActions.ts';
import { useProfileActions } from '../features/profile/useProfileActions.ts';

let sessionRestorePromise: ReturnType<typeof refreshRequest> | undefined;

export function useRuangKitStore() {
  const [token, setToken] = useState<string | null>(null);
  const [user, setUser] = useState<AuthUser | null>(null);
  const [state, setState] = useState<AppState | null>(null);
  const [workspaces, setWorkspaces] = useState<WorkspaceSummary[]>([]);
  const [activeWorkspaceId, setActiveWorkspaceId] = useState<string>('');
  const [pendingInvitations, setPendingInvitations] = useState<WorkspaceInvitationInfo[]>([]);
  const [devicePairing, setDevicePairing] = useState<NexusDeviceStartResponse | null>(null);
  const [wsStatus, setWsStatus] = useState<WsConnectionStatus>('closed');
  const [sessionLoading, setSessionLoading] = useState(true);
  const [authLoading, setAuthLoading] = useState(false);
  const [authProblem, setAuthProblem] = useState<ProblemDetail | null>(null);
  const [lastProblem, setLastProblem] = useState<ProblemDetail | null>(null);
  const [commandResult, setCommandResult] = useState<WsCommandResult | null>(null);
  const [toasts, setToasts] = useState<ToastItem[]>([]);

  const tokenRef = useRef<string | null>(null);
  tokenRef.current = token;
  const pollTimerRef = useRef<number | null>(null);
  const pairingRef = useRef<NexusDeviceStartResponse | null>(null);
  pairingRef.current = devicePairing;

  const commandResultSeqRef = useRef(0);
  const authRequestSequenceRef = useRef(0);
  const prevCoreStatusRef = useRef<Map<string, AppState['cores'][number]['status']> | null>(null);
  const toastTimersRef = useRef(new Map<string, number>());

  const wsClientRef = useRef<RuangKitWsClient | null>(null);
  const sessionRestoredRef = useRef(false);

  const refreshWorkspaces = useCallback(async (overrideToken?: string) => {
    const t = overrideToken ?? tokenRef.current;
    if (!t) return;
    try {
      const res = await fetchWorkspacesRequest(t);
      setWorkspaces(res.workspaces);
      setPendingInvitations(res.pendingInvitations);
    } catch {
      // Non-fatal background refresh
    }
  }, []);

  useEffect(() => {
    if (sessionRestoredRef.current) return;
    sessionRestoredRef.current = true;
    const requestSequence = authRequestSequenceRef.current;
    sessionRestorePromise ??= refreshRequest().finally(() => { sessionRestorePromise = undefined; });
    void sessionRestorePromise.then((res) => {
      if (requestSequence !== authRequestSequenceRef.current) return;
      setToken(res.token);
      setUser(res.user);
      setState(res.state);
      setActiveWorkspaceId(res.user.id);
      void refreshWorkspaces(res.token);
      setSessionLoading(false);
    }).catch(() => {
      if (requestSequence === authRequestSequenceRef.current) setSessionLoading(false);
    });
  }, [refreshWorkspaces]);

  const dismissToast = useCallback((id: string) => {
    const timer = toastTimersRef.current.get(id);
    if (timer !== undefined) {
      window.clearTimeout(timer);
      toastTimersRef.current.delete(id);
    }
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  const pushToast = useCallback(
    (toast: Omit<ToastItem, 'id'>) => {
      const id = `tst-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
      setToasts((prev) => [{ ...toast, id }, ...prev].slice(0, 4));
      const timer = window.setTimeout(() => {
        toastTimersRef.current.delete(id);
        setToasts((prev) => prev.filter((t) => t.id !== id));
      }, 4500);
      toastTimersRef.current.set(id, timer);
    },
    []
  );

  useEffect(() => () => {
    toastTimersRef.current.forEach((timer) => window.clearTimeout(timer));
    toastTimersRef.current.clear();
  }, []);

  const notifyFormError = useCallback(
    (title: string, message?: string) => {
      pushToast({ tone: 'error', title, message });
    },
    [pushToast]
  );

  const handleUnauthorized = useCallback(() => {
    authRequestSequenceRef.current += 1;
    if (pollTimerRef.current !== null) {
      window.clearTimeout(pollTimerRef.current);
      pollTimerRef.current = null;
    }
    setToken(null);
    setUser(null);
    setState(null);
    setWorkspaces([]);
    setActiveWorkspaceId('');
    setPendingInvitations([]);
    setDevicePairing(null);
    setSessionLoading(false);
    setAuthLoading(false);
    setAuthProblem(null);
    setWsStatus('closed');
    pushToast({ tone: 'warning', title: 'Session ended', message: 'Please sign in again.' });
  }, [pushToast]);

  const recoverSessionOrSignOut = useCallback(async (): Promise<string | null> => {
    const requestSequence = authRequestSequenceRef.current;
    try {
      sessionRestorePromise ??= refreshRequest().finally(() => {
        sessionRestorePromise = undefined;
      });
      const res = await sessionRestorePromise;
      if (requestSequence !== authRequestSequenceRef.current) return null;
      setToken(res.token);
      setUser(res.user);
      setState(res.state);
      return res.token;
    } catch {
      if (requestSequence === authRequestSequenceRef.current) {
        handleUnauthorized();
      }
      return null;
    }
  }, [handleUnauthorized]);

  useEffect(() => {
    if (!token) return;
    const requestSequence = authRequestSequenceRef.current;
    const timer = window.setTimeout(() => {
      void refreshRequest().then((res) => {
        if (requestSequence !== authRequestSequenceRef.current) return;
        setToken(res.token);
        setUser(res.user);
        setState(res.state);
      }).catch(() => { if (requestSequence === authRequestSequenceRef.current) handleUnauthorized(); });
    }, 12 * 60 * 1000);
    return () => window.clearTimeout(timer);
  }, [token, handleUnauthorized]);

  useEffect(() => {
    const client = new RuangKitWsClient({
      onStatus: setWsStatus,
      onState: (nextState) => {
        const cores = Array.isArray(nextState.cores) ? nextState.cores : [];
        const prevMap = prevCoreStatusRef.current;
        const nextMap = new Map(cores.map((c) => [c.id, c.status]));
        if (prevMap === null) {
          if (cores.length > 0) {
            prevCoreStatusRef.current = nextMap;
          }
        } else {
          for (const core of cores) {
            const prev = prevMap.get(core.id);
            if (prev === 'connected' && (core.status === 'disconnected' || core.status === 'error')) {
              pushToast({
                tone: 'error',
                title: 'Core offline',
                message: `${core.name} is ${core.status === 'error' ? 'unreachable (auth/identity error)' : 'offline'}${core.error ? `: ${core.error}` : '.'}`,
              });
            } else if ((prev === 'disconnected' || prev === 'error') && core.status === 'connected') {
              pushToast({
                tone: 'success',
                title: 'Core reconnected',
                message: `${core.name} is back online.`,
              });
            }
          }
          prevCoreStatusRef.current = nextMap;
        }
        setState(nextState);
      },
      onCommandOk: (action, traceparent) => {
        setLastProblem(null);
        commandResultSeqRef.current += 1;
        setCommandResult({
          seq: commandResultSeqRef.current,
          action,
          traceparent,
          ok: true,
        });
        const toastCfg = SUCCESS_TOAST_MAP[action];
        if (toastCfg) {
          pushToast({
            tone: 'success',
            title: toastCfg.title,
            message: toastCfg.message,
          });
        }
      },
      onProblem: (problem, traceparent, action) => {
        setLastProblem(problem);
        if (action && traceparent) {
          commandResultSeqRef.current += 1;
          setCommandResult({
            seq: commandResultSeqRef.current,
            action,
            traceparent,
            ok: false,
            problem,
          });
        }
        const problemSlug = problem.type?.split('/').pop();
        const isLocalProblem =
          problem.errorCode?.startsWith('ws-') === true || problemSlug?.startsWith('ws-') === true;
        const isUpstreamCoreProblem =
          problem.errorCode === 'upstream-core-error' ||
          problem.errorCode === 'core-client-error' ||
          problem.errorCode === 'core-offline' ||
          problemSlug === 'upstream-core-error' ||
          problemSlug === 'core-client-error' ||
          problemSlug === 'core-offline';
        const is5xx = !isLocalProblem && !isUpstreamCoreProblem && problem.status >= 500;
        pushToast({
          tone: 'error',
          title: is5xx ? 'Server Error' : problem.title,
          message: is5xx
            ? 'Internal service error. Check server logs using Trace ID.'
            : problem.detail,
          traceId: problem.traceId,
        });
      },
      onUnauthorized: () => {
        void recoverSessionOrSignOut();
      },
    });
    wsClientRef.current = client;
    return () => {
      client.disconnect();
      wsClientRef.current = null;
    };
  }, [pushToast, recoverSessionOrSignOut]);

  useEffect(() => {
    const client = wsClientRef.current;
    if (!client) return;
    if (token) {
      client.connect(token);
    } else {
      client.disconnect();
    }
  }, [token]);

  const send = useCallback(
    (action: WsClientAction, data: Record<string, unknown> = {}) => {
      setLastProblem(null);
      return wsClientRef.current?.sendCommand(action, data);
    },
    []
  );

  const clearPollTimer = useCallback(() => {
    if (pollTimerRef.current !== null) {
      window.clearTimeout(pollTimerRef.current);
      pollTimerRef.current = null;
    }
  }, []);

  useEffect(() => () => clearPollTimer(), [clearPollTimer]);

  const cancelNexusSignIn = useCallback(async () => {
    clearPollTimer();
    const active = pairingRef.current;
    setDevicePairing(null);
    setAuthLoading(false);
    if (active) {
      await cancelNexusDeviceRequest(active.transactionId);
    }
  }, [clearPollTimer]);

  const startNexusSignIn = useCallback(async () => {
    const requestSequence = ++authRequestSequenceRef.current;
    clearPollTimer();
    setAuthLoading(true);
    setAuthProblem(null);
    try {
      const started = await startNexusDeviceRequest();
      if (requestSequence !== authRequestSequenceRef.current) return;
      setDevicePairing(started);
      setAuthLoading(false);

      const pollOnce = async (delayMs: number) => {
        pollTimerRef.current = window.setTimeout(async () => {
          if (requestSequence !== authRequestSequenceRef.current) return;
          try {
            const res = await pollNexusDeviceRequest(started.transactionId);
            if (requestSequence !== authRequestSequenceRef.current) return;
            if (res.status === 'pending') {
              void pollOnce(Math.max(2000, res.retryAfterSeconds * 1000));
              return;
            }
            setDevicePairing(null);
            if (res.status === 'complete') {
              setToken(res.token);
              setUser(res.user);
              setState(res.state);
              setActiveWorkspaceId(res.user.id);
              void refreshWorkspaces(res.token);
              pushToast({ tone: 'success', title: 'Signed in', message: res.user.name });
              return;
            }
            setAuthProblem({
              type: 'https://ruangkit.io/problems/nexus-auth-failed',
              title: res.status === 'denied' ? 'Access Denied' : 'Pairing Expired',
              status: 401,
              detail: res.status === 'denied' ? 'Nexus sign-in was cancelled.' : 'Verification code expired. Please try again.',
            });
          } catch (err) {
            if (requestSequence !== authRequestSequenceRef.current) return;
            setDevicePairing(null);
            if (err instanceof ApiProblemError) {
              setAuthProblem(err.problem);
            } else {
              setAuthProblem({
                type: 'https://ruangkit.io/problems/network-error',
                title: 'Sign In Failed',
                status: 500,
                detail: err instanceof Error ? err.message : 'Nexus polling failed.',
              });
            }
          }
        }, delayMs);
      };
      void pollOnce(started.intervalSeconds * 1000);
    } catch (err) {
      if (requestSequence !== authRequestSequenceRef.current) return;
      setAuthLoading(false);
      if (err instanceof ApiProblemError) {
        setAuthProblem(err.problem);
      } else {
        setAuthProblem({
          type: 'https://ruangkit.io/problems/network-error',
          title: 'Sign In Failed',
          status: 500,
          detail: err instanceof Error ? err.message : 'Could not start Nexus sign-in.',
        });
      }
    }
  }, [clearPollTimer, pushToast, refreshWorkspaces]);

  const switchWorkspace = useCallback(
    (workspaceId: string) => {
      setActiveWorkspaceId(workspaceId);
      send('workspace:select', { workspaceId });
    },
    [send]
  );

  const logout = useCallback(async () => {
    const current = tokenRef.current;
    authRequestSequenceRef.current += 1;
    clearPollTimer();
    wsClientRef.current?.disconnect();
    setToken(null);
    setUser(null);
    setState(null);
    setWorkspaces([]);
    setActiveWorkspaceId('');
    setPendingInvitations([]);
    setDevicePairing(null);
    setSessionLoading(false);
    setAuthLoading(false);
    setAuthProblem(null);
    setLastProblem(null);
    pushToast({ tone: 'info', title: 'Signed out' });
    if (current) {
      try {
        await logoutRequest(current);
      } catch (err) {
        pushToast({
          tone: 'warning',
          title: 'Server sign-out failed',
          message: err instanceof Error ? err.message : 'Session revocation failed.',
        });
      }
    }
  }, [clearPollTimer, pushToast]);

  // All commands flow strictly: FE => WS => Cloud => RuangKitCore => Device.
  // Feature action hooks own their command payloads; the session hook keeps a
  // single token, websocket and toast lifecycle.
  const actions = {
    ...useWorkspaceActions(send),
    ...useCoreActions({
      send,
      tokenRef,
      handleUnauthorized,
      recoverSession: recoverSessionOrSignOut,
      pushToast,
    }),
    ...useDeviceActions(send),
    ...useDashboardActions(send),
    ...useAutomationActions(send),
    ...useHardwareActions(send),
    ...useProfileActions(send),
  };

  return {
    token,
    user,
    state,
    workspaces,
    activeWorkspaceId: activeWorkspaceId || user?.id || '',
    pendingInvitations,
    devicePairing,
    wsStatus,
    sessionLoading,
    authLoading,
    authProblem,
    lastProblem,
    commandResult,
    toasts,
    dismissToast,
    notifyFormError,
    clearProblem: () => setLastProblem(null),
    authActions: {
      startNexusSignIn,
      cancelNexusSignIn,
      logout,
      clearAuthError: () => setAuthProblem(null),
    },
    workspaceActions: {
      switchWorkspace,
      refreshWorkspaces: () => refreshWorkspaces(),
    },
    actions,
  };
}
