import { useCallback, useEffect, useRef, useState } from 'react';
import type { ProblemDetail, WsClientAction } from '../domain/standards';
import {
  ApiProblemError,
  inspectCoreDbRequest,
  loginRequest,
  logoutRequest,
  refreshRequest,
  registerRequest,
  runCoreConsoleRequest,
} from '../infrastructure/authClient';
import { RuangKitWsClient, type WsConnectionStatus } from '../infrastructure/wsClient';
import type { ToastItem } from '../components/ui/ToastContainer';
import type {
  AppState,
  AuthUser,
  AutomationRule,
  DashboardWidget,
  DeviceCategory,
  DeviceGroup,
  HouseholdMember,
  IntegrationProtocol,
  Room,
  Scene,
  SecurityMode,
} from '../types/iot';

let sessionRestorePromise: ReturnType<typeof refreshRequest> | undefined;

const SUCCESS_TOAST_MAP: Partial<Record<WsClientAction, { title: string; message?: string }>> = {
  'core:add': { title: 'Core linked' },
  'core:configure': { title: 'Core updated', message: 'Connection active' },
  'core:sync': { title: 'Core synced' },
  'core:remove': { title: 'Core removed' },
  'core:logs:clear': { title: 'Core logs cleared' },
  'cloud-mqtt:configure': { title: 'Cloud Broker saved', message: 'Dual-broker bridge active' },
  'cloud-mqtt:sync': { title: 'Cloud MQTT synced' },
  'mqtt:publish': { title: 'MQTT sent' },
  'zigbee:permit-join': { title: 'Zigbee pairing', message: 'Join open for 60s' },
  'tuya:cloud:configure': { title: 'Tuya Cloud linked' },
  'tuya:cloud:sync': { title: 'Tuya synced' },
  'tuya:local:discover': { title: 'LAN scan complete' },
  'tuya:local:connect': { title: 'Tuya Local connected' },
  'tuya:mode:switch': { title: 'Tuya mode updated' },
  'device:provision': { title: 'Device added' },
  'room:add': { title: 'Room added' },
  'group:add': { title: 'Group created' },
  'widget:add': { title: 'Widget pinned' },
  'scene:add': { title: 'Scene saved' },
  'scene:delete': { title: 'Scene removed' },
  'automation:add': { title: 'Rule saved' },
  'member:add': { title: 'Member added' },
  'profile:update': { title: 'Profile updated' },
  'workspace:reset': { title: 'Workspace reset' },
};

export function useRuangKitStore() {
  const [token, setToken] = useState<string | null>(null);
  const [user, setUser] = useState<AuthUser | null>(null);
  const [state, setState] = useState<AppState | null>(null);
  const [wsStatus, setWsStatus] = useState<WsConnectionStatus>('closed');
  const [authLoading, setAuthLoading] = useState(false);
  const [authProblem, setAuthProblem] = useState<ProblemDetail | null>(null);
  const [lastProblem, setLastProblem] = useState<ProblemDetail | null>(null);
  const [toasts, setToasts] = useState<ToastItem[]>([]);

  const tokenRef = useRef<string | null>(null);
  tokenRef.current = token;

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
    }).catch(() => {});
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
      onCommandOk: (action) => {
        setLastProblem(null);
        const toastCfg = SUCCESS_TOAST_MAP[action];
        if (toastCfg) {
          pushToast({
            tone: 'success',
            title: toastCfg.title,
            message: toastCfg.message,
          });
        }
      },
      onProblem: (problem) => {
        setLastProblem(problem);
        const is5xx = problem.status >= 500;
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
      wsClientRef.current?.sendCommand(action, data);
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
        if (requestSequence === authRequestSequenceRef.current) setAuthLoading(false);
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
        if (requestSequence === authRequestSequenceRef.current) setAuthLoading(false);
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
    setAuthLoading(false);
    setAuthProblem(null);
    setLastProblem(null);
    pushToast({ tone: 'info', title: 'Signed out' });
    if (current) {
      await logoutRequest(current);
    }
  }, [pushToast]);

  // All commands flow strictly: FE => WS => Cloud => RuangKitCore => Device
  const actions = {
    setActiveHome: useCallback((homeId: string) => send('home:select', { homeId }), [send]),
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
        transportMode: 'http' | 'cloud-mqtt' | 'hybrid';
      }) => send('core:configure', payload),
      [send]
    ),
    removeCore: useCallback((coreId: string) => send('core:remove', { coreId }), [send]),
    syncCore: useCallback((coreId?: string) => send('core:sync', { coreId }), [send]),
    clearCoreLogs: useCallback((coreId?: string) => send('core:logs:clear', { coreId }), [send]),
    inspectCoreDb: useCallback(
      async (coreId: string, table = 'core_logs', limit = 25, signal?: AbortSignal) => {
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
            pushToast({
              tone: 'error',
              title: err.problem.status >= 500 ? 'Server Error' : err.problem.title,
              message: err.problem.detail,
              traceId: err.problem.traceId,
            });
          } else {
            pushToast({ tone: 'error', title: 'DB Error', message: 'Failed to inspect Core DB.' });
          }
          return null;
        }
      },
      [handleUnauthorized, pushToast]
    ),
    runCoreConsole: useCallback(
      async (coreId: string, command: string, signal?: AbortSignal) => {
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
            pushToast({
              tone: 'error',
              title: err.problem.status >= 500 ? 'Server Error' : err.problem.title,
              message: err.problem.detail,
              traceId: err.problem.traceId,
            });
          } else {
            pushToast({ tone: 'error', title: 'Console Error', message: 'Command failed.' });
          }
          return null;
        }
      },
      [handleUnauthorized, pushToast]
    ),
    toggleDevice: useCallback(
      (deviceId: string, source?: string) => send('device:toggle', { deviceId, source }),
      [send]
    ),
    setDeviceLevel: useCallback(
      (deviceId: string, level: number) => send('device:level', { deviceId, level }),
      [send]
    ),
    toggleFavoriteDevice: useCallback(
      (deviceId: string) => send('device:favorite', { deviceId }),
      [send]
    ),
    deleteDevice: useCallback((deviceId: string) => send('device:delete', { deviceId }), [send]),
    provisionDevice: useCallback(
      (payload: {
        name: string;
        roomId: string;
        category: DeviceCategory;
        protocol: IntegrationProtocol;
        coreId?: string;
        mqttTopic?: string;
        commandTopic?: string;
        wattage?: number;
        addAsFavorite?: boolean;
      }) => send('device:provision', payload),
      [send]
    ),
    toggleGroup: useCallback((groupId: string) => send('group:toggle', { groupId }), [send]),
    addDeviceGroup: useCallback(
      (group: Omit<DeviceGroup, 'id'>) => send('group:add', group),
      [send]
    ),
    deleteDeviceGroup: useCallback((groupId: string) => send('group:delete', { groupId }), [send]),
    adjustThermostat: useCallback(
      (deltaOrValue: number, isAbsolute = false) =>
        send('thermostat:set', { deltaOrValue, isAbsolute }),
      [send]
    ),
    toggleThermostat: useCallback(() => send('thermostat:toggle'), [send]),
    setSecurityMode: useCallback((mode: SecurityMode) => send('security:set', { mode }), [send]),
    updateVirtualPin: useCallback(
      (mcuId: string, pinName: string, value: number | boolean | string) =>
        send('mcu:pin:set', { mcuId, pinName, value }),
      [send]
    ),
    publishMqtt: useCallback(
      (topic: string, payload: Record<string, unknown>, coreId?: string) =>
        send('mqtt:publish', { topic, payload, coreId }),
      [send]
    ),
    configureCloudMqtt: useCallback(
      (payload: {
        brokerUrl: string;
        username?: string;
        password?: string;
        clientGroup?: string;
        useSharedSub?: boolean;
      }) => send('cloud-mqtt:configure', payload),
      [send]
    ),
    syncCloudMqtt: useCallback(
      (coreKey?: string) => send('cloud-mqtt:sync', { coreKey }),
      [send]
    ),
    addWidget: useCallback(
      (widget: Omit<DashboardWidget, 'id'>) => send('widget:add', widget),
      [send]
    ),
    removeWidget: useCallback((widgetId: string) => send('widget:delete', { widgetId }), [send]),
    runScene: useCallback((sceneId: string) => send('scene:run', { sceneId }), [send]),
    addScene: useCallback((scene: Omit<Scene, 'id'>) => send('scene:add', scene), [send]),
    deleteScene: useCallback((sceneId: string) => send('scene:delete', { sceneId }), [send]),
    toggleAutomation: useCallback((ruleId: string) => send('automation:toggle', { ruleId }), [send]),
    testRunAutomation: useCallback((ruleId: string) => send('automation:test', { ruleId }), [send]),
    addAutomation: useCallback(
      (rule: Omit<AutomationRule, 'id'>) => send('automation:add', rule),
      [send]
    ),
    deleteAutomation: useCallback((ruleId: string) => send('automation:delete', { ruleId }), [send]),
    startZigbeePermitJoin: useCallback(
      (coreId?: string) => send('zigbee:permit-join', { coreId }),
      [send]
    ),
    switchTuyaMode: useCallback(
      (deviceId: string, mode: 'cloud' | 'local') =>
        send('tuya:mode:switch', { deviceId, mode }),
      [send]
    ),
    addRoom: useCallback(
      (room: Omit<Room, 'id' | 'homeId' | 'mapX' | 'mapY'>) => send('room:add', room),
      [send]
    ),
    deleteRoom: useCallback((roomId: string) => send('room:delete', { roomId }), [send]),
    addMember: useCallback(
      (member: Omit<HouseholdMember, 'id' | 'mapX' | 'mapY'>) => send('member:add', member),
      [send]
    ),
    removeMember: useCallback((memberId: string) => send('member:delete', { memberId }), [send]),
    updateProfile: useCallback(
      (patch: Partial<AppState['profile']>) => send('profile:update', patch),
      [send]
    ),
    markAllNotificationsRead: useCallback(() => send('notifications:read-all'), [send]),
    resetWorkspace: useCallback(() => send('workspace:reset'), [send]),
  };

  return {
    user,
    state,
    wsStatus,
    authLoading,
    authProblem,
    lastProblem,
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
