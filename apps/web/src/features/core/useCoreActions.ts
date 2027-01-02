import { useCallback } from 'react';
import type { CoreDbInspection, CoreConsoleResult, WsClientAction } from '@ruangkit/contracts';
import {
  ApiProblemError,
  inspectCoreDbRequest,
  runCoreConsoleRequest,
} from '../../shared/infrastructure/authClient.ts';
import type { ToastItem } from '../../shared/ui/ToastContainer.tsx';

export interface CoreActionDeps {
  send: (action: WsClientAction, data?: Record<string, unknown>) => string | undefined;
  tokenRef: { current: string | null };
  handleUnauthorized: () => void;
  pushToast: (toast: Omit<ToastItem, 'id'>) => void;
}

export function useCoreActions({ send, tokenRef, handleUnauthorized, pushToast }: CoreActionDeps) {
  const inspectCoreDb = useCallback(
    async (
      coreId: string,
      table = 'core_logs',
      limit = 25,
      signal?: AbortSignal
    ): Promise<CoreDbInspection | null> => {
      const current = tokenRef.current;
      if (!current) return null;
      try {
        return await inspectCoreDbRequest(current, coreId, table, limit, signal);
      } catch (err) {
        if (signal?.aborted) return null;
        if (err instanceof ApiProblemError) {
          if (err.problem.status === 401) {
            if (current === tokenRef.current) handleUnauthorized();
            return null;
          }
          const slug = err.problem.type?.split('/').pop();
          const isUpstream =
            err.problem.errorCode === 'upstream-core-error' ||
            err.problem.errorCode === 'core-client-error' ||
            slug === 'upstream-core-error' ||
            slug === 'core-client-error';
          pushToast({
            tone: 'error',
            title: !isUpstream && err.problem.status >= 500 ? 'Server Error' : err.problem.title,
            message: err.problem.detail,
            traceId: err.problem.traceId,
          });
        } else {
          pushToast({ tone: 'error', title: 'DB Error', message: 'Failed to inspect Core DB.' });
        }
        return null;
      }
    },
    [handleUnauthorized, pushToast, tokenRef]
  );

  const runCoreConsole = useCallback(
    async (
      coreId: string,
      command: string,
      signal?: AbortSignal
    ): Promise<CoreConsoleResult | null> => {
      const current = tokenRef.current;
      if (!current) return null;
      try {
        return await runCoreConsoleRequest(current, coreId, command, signal);
      } catch (err) {
        if (signal?.aborted) return null;
        if (err instanceof ApiProblemError) {
          if (err.problem.status === 401) {
            if (current === tokenRef.current) handleUnauthorized();
            return null;
          }
          const slug = err.problem.type?.split('/').pop();
          const isUpstream =
            err.problem.errorCode === 'upstream-core-error' ||
            err.problem.errorCode === 'core-client-error' ||
            slug === 'upstream-core-error' ||
            slug === 'core-client-error';
          pushToast({
            tone: 'error',
            title: !isUpstream && err.problem.status >= 500 ? 'Server Error' : err.problem.title,
            message: err.problem.detail,
            traceId: err.problem.traceId,
          });
        } else {
          pushToast({ tone: 'error', title: 'Console Error', message: 'Command failed.' });
        }
        return null;
      }
    },
    [handleUnauthorized, pushToast, tokenRef]
  );

  return {
    selectCore: useCallback((coreId: string) => send('core:select', { coreId }), [send]),
    addCore: useCallback(
      (payload: {
        name: string;
        url?: string;
        token?: string;
        coreKey?: string;
        transportMode: 'http' | 'cloud-mqtt' | 'hybrid';
      }) => send('core:add', payload),
      [send]
    ),
    configureCore: useCallback(
      (payload: {
        coreId?: string;
        name?: string;
        url?: string;
        token?: string;
        coreKey?: string;
        transportMode?: 'http' | 'cloud-mqtt' | 'hybrid';
      }) => send('core:configure', payload),
      [send]
    ),
    removeCore: useCallback((coreId: string) => send('core:remove', { coreId }), [send]),
    syncCore: useCallback((coreId?: string) => send('core:sync', { coreId }), [send]),
    clearCoreLogs: useCallback((coreId?: string) => send('core:logs:clear', { coreId }), [send]),
    inspectCoreDb,
    runCoreConsole,
  };
}
