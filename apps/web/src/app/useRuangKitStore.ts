import { useCallback, useEffect, useRef, useState } from 'react';
import type { ProblemDetail, WsClientAction } from '@ruangkit/contracts';
import {
  ApiProblemError,
  loginRequest,
  logoutRequest,
  refreshRequest,
  registerRequest,
} from '../shared/infrastructure/authClient.ts';
import { RuangKitWsClient, type WsConnectionStatus } from '../shared/infrastructure/wsClient.ts';
import type { ToastItem } from '../shared/ui/ToastContainer.tsx';
import type { AppState, AuthUser } from '@ruangkit/contracts';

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
  const [wsStatus, setWsStatus] = useState<WsConnectionStatus>('closed');
  const [sessionLoading, setSessionLoading] = useState(true);
  const [authLoading, setAuthLoading] = useState(false);
  const [authProblem, setAuthProblem] = useState<ProblemDetail | null>(null);
  const [lastProblem, setLastProblem] = useState<ProblemDetail | null>(null);
  const [commandResult, setCommandResult] = useState<WsCommandResult | null>(null);
  const [toasts, setToasts] = useState<ToastItem[]>([]);

  const tokenRef = useRef<string | null>(null);
  tokenRef.current = token;

  const commandResultSeqRef = useRef(0);
  const authRequestSequenceRef = useRef(0);
  const toastTimersRef = useRef(new Map<string, number>());

  const wsClientRef = useRef<RuangKitWsClient | null>(null);
  const sessionRestoredRef = useRef(false);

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
      setSessionLoading(false);
    }).catch(() => {
      if (requestSequence === authRequestSequenceRef.current) setSessionLoading(false);
    });
  }, []);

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
    setToken(null);
    setUser(null);
    setState(null);
    setSessionLoading(false);
    setAuthLoading(false);
    setAuthProblem(null);
    setWsStatus('closed');
    pushToast({ tone: 'warning', title: 'Session ended', message: 'Please sign in again.' });
  }, [pushToast]);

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
        const isLocalProblem = problem.errorCode?.startsWith('ws-') === true;
        const isUpstreamCoreProblem = problem.errorCode === 'upstream-core-error' || problem.errorCode === 'core-client-error';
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
      onUnauthorized: handleUnauthorized,
    });
    wsClientRef.current = client;
    return () => {
      client.disconnect();
      wsClientRef.current = null;
    };
  }, [handleUnauthorized, pushToast]);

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

  const login = useCallback(
    async (email: string, password: string): Promise<boolean> => {
      const requestSequence = ++authRequestSequenceRef.current;
      setAuthLoading(true);
      setAuthProblem(null);
      try {
        const res = await loginRequest(email, password);
        if (requestSequence !== authRequestSequenceRef.current) return false;
        setToken(res.token);
        setUser(res.user);
        setState(res.state);
        pushToast({ tone: 'success', title: 'Signed in', message: res.user.name });
        return true;
      } catch (err) {
        if (requestSequence !== authRequestSequenceRef.current) return false;
        if (err instanceof ApiProblemError) {
          setAuthProblem(err.problem);
          pushToast({
            tone: 'error',
            title: err.problem.status >= 500 ? 'Server Error' : err.problem.title,
            message: err.problem.detail,
            traceId: err.problem.traceId,
          });
        } else {
          const msg = err instanceof Error ? err.message : 'Sign in failed.';
          setAuthProblem({
            type: 'https://ruangkit.io/problems/network-error',
            title: 'Sign In Failed',
            status: 500,
            detail: msg,
          });
          pushToast({ tone: 'error', title: 'Sign In Failed', message: msg });
        }
        return false;
      } finally {
        if (requestSequence === authRequestSequenceRef.current) {
          setAuthLoading(false);
          setSessionLoading(false);
        }
      }
    },
    [pushToast]
  );

  const register = useCallback(
    async (name: string, email: string, password: string): Promise<boolean> => {
      const requestSequence = ++authRequestSequenceRef.current;
      setAuthLoading(true);
      setAuthProblem(null);
      try {
        const res = await registerRequest(name, email, password);
        if (requestSequence !== authRequestSequenceRef.current) return false;
        setToken(res.token);
        setUser(res.user);
        setState(res.state);
        pushToast({ tone: 'success', title: 'Account created', message: res.user.name });
        return true;
      } catch (err) {
        if (requestSequence !== authRequestSequenceRef.current) return false;
        if (err instanceof ApiProblemError) {
          setAuthProblem(err.problem);
          pushToast({
            tone: 'error',
            title: err.problem.status >= 500 ? 'Server Error' : err.problem.title,
            message: err.problem.detail,
            traceId: err.problem.traceId,
          });
        } else {
          const msg = err instanceof Error ? err.message : 'Registration failed.';
          setAuthProblem({
            type: 'https://ruangkit.io/problems/network-error',
            title: 'Registration Failed',
            status: 500,
            detail: msg,
          });
          pushToast({ tone: 'error', title: 'Registration Failed', message: msg });
        }
        return false;
      } finally {
        if (requestSequence === authRequestSequenceRef.current) {
          setAuthLoading(false);
          setSessionLoading(false);
        }
      }
    },
    [pushToast]
  );

  const logout = useCallback(async () => {
    const current = tokenRef.current;
    authRequestSequenceRef.current += 1;
    wsClientRef.current?.disconnect();
    setToken(null);
    setUser(null);
    setState(null);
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
  }, [pushToast]);

  // All commands flow strictly: FE => WS => Cloud => RuangKitCore => Device.
  // Feature action hooks own their command payloads; the session hook keeps a
  // single token, websocket and toast lifecycle.
  const actions = {
    ...useWorkspaceActions(send),
    ...useCoreActions({ send, tokenRef, handleUnauthorized, pushToast }),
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
      login,
      register,
      logout,
      clearAuthError: () => setAuthProblem(null),
    },
    actions,
  };
}
