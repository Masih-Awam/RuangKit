// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import { StrictMode } from 'react';
import type { AppState, CoreDbInspection } from '@ruangkit/contracts';
import type { WsClientCallbacks } from '../../src/shared/infrastructure/wsClient.ts';
import type { AuthResponse } from '../../src/shared/infrastructure/authClient.ts';

const mockState = {
  wsCallbacks: null as WsClientCallbacks | null,
  connectSpy: vi.fn<(token: string) => void>(),
  disconnectSpy: vi.fn<() => void>(),
  sendCommandSpy: vi.fn<(action: string, data?: Record<string, unknown>) => void>(),
  loginRequestSpy: vi.fn<(email: string, password: string) => Promise<AuthResponse>>(),
  registerRequestSpy: vi.fn<(name: string, email: string, password: string) => Promise<AuthResponse>>(),
  refreshRequestSpy: vi.fn<() => Promise<AuthResponse>>(async () => { throw new Error('no refresh session'); }),
  logoutRequestSpy: vi.fn<(token: string) => Promise<void>>(async () => {}),
  inspectCoreDbSpy: vi.fn<(token: string, coreId: string, table: string, limit?: number, signal?: AbortSignal) => Promise<CoreDbInspection>>(),
  runCoreConsoleSpy: vi.fn<(token: string, coreId: string, command: string, signal?: AbortSignal) => Promise<unknown>>(),
};

vi.mock('../../src/shared/infrastructure/wsClient.ts', () => ({
  RuangKitWsClient: class {
    constructor(callbacks: WsClientCallbacks) {
      mockState.wsCallbacks = callbacks;
    }
    connect(token: string) {
      mockState.connectSpy(token);
    }
    disconnect() {
      mockState.disconnectSpy();
    }
    sendCommand(action: string, data?: Record<string, unknown>) {
      mockState.sendCommandSpy(action, data);
    }
  },
}));

vi.mock('../../src/shared/infrastructure/authClient.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/shared/infrastructure/authClient.ts')>();
  return {
    ...actual,
    loginRequest: (email: string, password: string) => mockState.loginRequestSpy(email, password),
    registerRequest: (name: string, email: string, password: string) => mockState.registerRequestSpy(name, email, password),
    refreshRequest: () => mockState.refreshRequestSpy(),
    logoutRequest: (token: string) => mockState.logoutRequestSpy(token),
    inspectCoreDbRequest: (token: string, coreId: string, table: string, limit?: number, signal?: AbortSignal) => mockState.inspectCoreDbSpy(token, coreId, table, limit, signal),
    runCoreConsoleRequest: (token: string, coreId: string, command: string, signal?: AbortSignal) => mockState.runCoreConsoleSpy(token, coreId, command, signal),
  };
});

import { ApiProblemError } from '../../src/shared/infrastructure/authClient.ts';
import { useRuangKitStore } from '../../src/app/useRuangKitStore.ts';

describe('src/store/useRuangKitStore', () => {
  afterEach(() => {
    vi.clearAllMocks();
    vi.useRealTimers();
  });

  it('restores a cookie session once under React StrictMode effect replay', async () => {
    const restored = {
      token: 'jwt-restored', user: { id: 'u1', name: 'Alice', email: 'a@example.com', role: 'Member' as const },
      state: { homes: [], devices: [], scenes: [], automations: [], members: [], widgets: [], activeHomeId: '' } as unknown as AppState,
    };
    mockState.refreshRequestSpy.mockResolvedValueOnce(restored);
    const { result } = renderHook(() => useRuangKitStore(), { wrapper: StrictMode });
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });
    expect(mockState.refreshRequestSpy).toHaveBeenCalledTimes(1);
    expect(result.current.user?.id).toBe('u1');
    expect(result.current.sessionLoading).toBe(false);
  });

  it('handles login, register, logout, toast lifecycle, WS callbacks, core inspection, and all actions', async () => {
    vi.useFakeTimers();
    const { result, unmount } = renderHook(() => useRuangKitStore());

    expect(result.current.user).toBeNull();
    expect(result.current.state).toBeNull();

    // Unauthenticated inspectCoreDb / runCoreConsole return null
    expect(await result.current.actions.inspectCoreDb('c1')).toBeNull();
    expect(await result.current.actions.runCoreConsole('c1', 'ping')).toBeNull();

    // Logout without token
    await act(async () => {
      await result.current.authActions.logout();
    });
    expect(mockState.logoutRequestSpy).not.toHaveBeenCalled();

    // notifyFormError & manual dismissToast + auto-dismiss timeout
    act(() => {
      result.current.notifyFormError('Bad Input', 'Check fields');
    });
    expect(result.current.toasts.length).toBeGreaterThan(0);
    const toastId = result.current.toasts[0].id;
    act(() => {
      result.current.dismissToast(toastId);
    });
    act(() => {
      result.current.notifyFormError('Auto Dismiss');
    });
    act(() => {
      vi.advanceTimersByTime(4600);
    });

    // Login failures: ApiProblemError (4xx & 5xx), Error, non-Error
    mockState.loginRequestSpy.mockRejectedValueOnce(
      new ApiProblemError({ type: 't', title: 'Invalid', status: 401, detail: 'bad pass', traceId: 't1' })
    );
    expect(await act(async () => result.current.authActions.login('a@b.c', 'bad'))).toBe(false);
    expect(result.current.authProblem?.status).toBe(401);

    mockState.loginRequestSpy.mockRejectedValueOnce(
      new ApiProblemError({ type: 't', title: 'Server', status: 500, detail: 'secret', traceId: 't2' })
    );
    expect(await act(async () => result.current.authActions.login('a@b.c', 'bad'))).toBe(false);

    mockState.loginRequestSpy.mockRejectedValueOnce(new Error('network down'));
    expect(await act(async () => result.current.authActions.login('a@b.c', 'bad'))).toBe(false);

    mockState.loginRequestSpy.mockRejectedValueOnce('raw-err');
    expect(await act(async () => result.current.authActions.login('a@b.c', 'bad'))).toBe(false);

    act(() => {
      result.current.authActions.clearAuthError();
    });
    expect(result.current.authProblem).toBeNull();

    // Register failures: ApiProblemError (4xx & 5xx), Error, non-Error
    mockState.registerRequestSpy.mockRejectedValueOnce(
      new ApiProblemError({ type: 't', title: 'Conflict', status: 409, detail: 'exists' })
    );
    expect(await act(async () => result.current.authActions.register('A', 'a@b.c', 'pw'))).toBe(false);

    mockState.registerRequestSpy.mockRejectedValueOnce(
      new ApiProblemError({ type: 't', title: 'Err', status: 503, detail: 'down' })
    );
    expect(await act(async () => result.current.authActions.register('A', 'a@b.c', 'pw'))).toBe(false);

    mockState.registerRequestSpy.mockRejectedValueOnce(new Error('reg net'));
    expect(await act(async () => result.current.authActions.register('A', 'a@b.c', 'pw'))).toBe(false);

    mockState.registerRequestSpy.mockRejectedValueOnce('reg-str');
    expect(await act(async () => result.current.authActions.register('A', 'a@b.c', 'pw'))).toBe(false);

    // Register success
    const fakeState = { activeCoreId: 'c1' } as AppState;
    mockState.registerRequestSpy.mockResolvedValueOnce({
      token: 'jwt-reg',
      user: { id: 'u1', name: 'Alice', email: 'a@b.c', role: 'Administrator' },
      state: fakeState,
    });
    expect(await act(async () => result.current.authActions.register('Alice', 'a@b.c', 'pw'))).toBe(true);
    expect(mockState.connectSpy).toHaveBeenCalledWith('jwt-reg');

    // Login success
    mockState.loginRequestSpy.mockResolvedValueOnce({
      token: 'jwt-login',
      user: { id: 'u1', name: 'Alice', email: 'a@b.c', role: 'Administrator' },
      state: fakeState,
    });
    expect(await act(async () => result.current.authActions.login('a@b.c', 'pw'))).toBe(true);
    expect(mockState.connectSpy).toHaveBeenCalledWith('jwt-login');

    // WS callbacks
    act(() => {
      mockState.wsCallbacks!.onStatus('open');
      mockState.wsCallbacks!.onState(fakeState);
      mockState.wsCallbacks!.onCommandOk?.('core:add', 'tp');
      mockState.wsCallbacks!.onCommandOk?.('device:toggle', 'tp'); // unmapped toast
      mockState.wsCallbacks!.onProblem({ type: 't', title: 'Bad', status: 422, detail: 'err', traceId: 't3' });
      mockState.wsCallbacks!.onProblem({ type: 't', title: 'Crash', status: 500, detail: 'secret', traceId: 't4' });
      result.current.clearProblem();
    });
    expect(result.current.wsStatus).toBe('open');
    expect(result.current.lastProblem).toBeNull();
    expect(result.current.commandResult).toMatchObject({
      action: 'device:toggle',
      traceparent: 'tp',
      ok: true,
    });
    act(() => {
      mockState.wsCallbacks!.onProblem(
        { type: 't', title: 'Rejected', status: 422, detail: 'bad widget', traceId: 't5' },
        'tp-rejected',
        'widget:update'
      );
    });
    expect(result.current.commandResult).toMatchObject({
      action: 'widget:update',
      traceparent: 'tp-rejected',
      ok: false,
      problem: { detail: 'bad widget' },
    });

    // Authenticated inspectCoreDb & runCoreConsole (success, ApiProblemError 4xx/5xx, generic error)
    mockState.inspectCoreDbSpy.mockResolvedValueOnce({ dbPath: '', sizeBytes: 0, tables: [], activeTable: 'core_logs', rows: [] });
    expect(await result.current.actions.inspectCoreDb('c1')).toMatchObject({ activeTable: 'core_logs' });

    mockState.inspectCoreDbSpy.mockRejectedValueOnce(
      new ApiProblemError({ type: 't', title: 'NotFound', status: 404, detail: 'missing' })
    );
    expect(await result.current.actions.inspectCoreDb('c1')).toBeNull();

    mockState.inspectCoreDbSpy.mockRejectedValueOnce(
      new ApiProblemError({ type: 't', title: 'Server', status: 500, detail: 'down' })
    );
    expect(await result.current.actions.inspectCoreDb('c1')).toBeNull();

    mockState.inspectCoreDbSpy.mockRejectedValueOnce(new Error('net'));
    expect(await result.current.actions.inspectCoreDb('c1')).toBeNull();

    mockState.runCoreConsoleSpy.mockResolvedValueOnce({ ok: true, command: 'ping', output: 'pong' });
    expect(await result.current.actions.runCoreConsole('c1', 'ping')).toMatchObject({ ok: true });

    mockState.runCoreConsoleSpy.mockRejectedValueOnce(
      new ApiProblemError({ type: 't', title: 'Bad', status: 400, detail: 'invalid' })
    );
    expect(await result.current.actions.runCoreConsole('c1', 'ping')).toBeNull();

    mockState.runCoreConsoleSpy.mockRejectedValueOnce(
      new ApiProblemError({ type: 't', title: 'Err', status: 502, detail: 'bad gw' })
    );
    expect(await result.current.actions.runCoreConsole('c1', 'ping')).toBeNull();

    mockState.runCoreConsoleSpy.mockRejectedValueOnce(new Error('net'));
    expect(await result.current.actions.runCoreConsole('c1', 'ping')).toBeNull();

    // Every single action wrapper
    act(() => {
      result.current.actions.setActiveHome('h1');
      result.current.actions.selectCore('c1');
      result.current.actions.addCore({ name: 'C', transportMode: 'http', url: 'https://x.io', token: 't' });
      result.current.actions.configureCore({ coreId: 'c1', transportMode: 'cloud-mqtt', coreKey: 'k' });
      result.current.actions.removeCore('c1');
      result.current.actions.syncCore('c1');
      result.current.actions.clearCoreLogs('c1');
      result.current.actions.toggleDevice('d1', 'Dashboard');
      result.current.actions.setDeviceLevel('d1', 50);
      result.current.actions.toggleFavoriteDevice('d1');
      result.current.actions.deleteDevice('d1');
      result.current.actions.provisionDevice({
        name: 'Lamp',
        roomId: 'r1',
        category: 'lighting',
        protocol: 'mqtt',
      });
      result.current.actions.discoverTuyaLocal('c1');
      result.current.actions.connectTuyaLocal({
        coreId: 'c1',
        deviceId: 'd1',
        localKey: 'k',
        version: '3.4',
      });
      result.current.actions.configureTuyaCloud({
        coreId: 'c1',
        region: 'sg',
        clientId: 'id',
        clientSecret: 'sec',
      });
      result.current.actions.syncCloud('c1');
      result.current.actions.toggleGroup('g1');
      result.current.actions.addDeviceGroup({ name: 'G', roomId: 'r1', deviceIds: [], icon: 'cpu' });
      result.current.actions.deleteDeviceGroup('g1');
      result.current.actions.adjustThermostat(22, true);
      result.current.actions.adjustThermostat(1);
      result.current.actions.toggleThermostat();
      result.current.actions.setSecurityMode('Armed Home');
      result.current.actions.updateVirtualPin('m1', 'V1', true);
      result.current.actions.publishMqtt('t/1', { on: true }, 'c1');
      result.current.actions.configureCloudMqtt({ brokerUrl: 'mqtts://b.io:8883' });
      result.current.actions.syncCloudMqtt('k');
      result.current.actions.addWidget({
        title: 'W',
        type: 'value',
        mcuId: 'm1',
        virtualPin: 'V1',
        roomId: 'r1',
        accent: 'blue',
      });
      result.current.actions.removeWidget('w1');
      result.current.actions.runScene('s1');
      result.current.actions.addScene({ name: 'S', accent: 'blue', icon: 'sun', actions: [] });
      result.current.actions.deleteScene('s1');
      result.current.actions.toggleAutomation('a1');
      result.current.actions.testRunAutomation('a1');
      result.current.actions.addAutomation({
        name: 'A',
        enabled: true,
        icon: 'sun',
        trigger: { type: 'virtualPin', sourceId: 'm1', sourceLabel: 'M', pin: 'V1', operator: '>', threshold: 1 },
        action: { type: 'device', targetId: 'd1', targetLabel: 'D', value: true },
      });
      result.current.actions.deleteAutomation('a1');
      result.current.actions.startZigbeePermitJoin('c1');
      result.current.actions.addRoom({ name: 'Study', floor: 'F1', targetTemp: 23, icon: 'cpu' });
      result.current.actions.deleteRoom('r1');
      result.current.actions.addMember({
        name: 'Nadia',
        email: 'n@b.c',
        role: 'Member',
        avatarVariant: 'nadia',
        locationLabel: 'Home',
        atHome: true,
      });
      result.current.actions.removeMember('mem1');
      result.current.actions.updateProfile({ name: 'Alice 2' });
      result.current.actions.markAllNotificationsRead();
      result.current.actions.resetWorkspace();
    });
    expect(mockState.sendCommandSpy).toHaveBeenCalledWith('workspace:reset', {});

    // onUnauthorized clears session
    act(() => {
      mockState.wsCallbacks!.onUnauthorized();
    });
    expect(result.current.user).toBeNull();

    // Login again and logout with active token
    mockState.loginRequestSpy.mockResolvedValueOnce({
      token: 'jwt-2',
      user: { id: 'u1', name: 'Alice', email: 'a@b.c', role: 'Administrator' },
      state: fakeState,
    });
    await act(async () => {
      await result.current.authActions.login('a@b.c', 'pw');
    });
    await act(async () => {
      await result.current.authActions.logout();
    });
    expect(mockState.logoutRequestSpy).toHaveBeenCalledWith('jwt-2');

    unmount();
    expect(mockState.disconnectSpy).toHaveBeenCalled();
  });

  it('ignores an auth response that finishes after logout', async () => {
    const { result } = renderHook(() => useRuangKitStore());
    let resolveLogin!: (value: { token: string; user: { id: string; name: string; email: string; role: 'Member' }; state: AppState }) => void;
    const pendingLogin = new Promise<{ token: string; user: { id: string; name: string; email: string; role: 'Member' }; state: AppState }>((resolve) => {
      resolveLogin = resolve;
    });
    mockState.loginRequestSpy.mockReturnValueOnce(pendingLogin);

    let loginResult!: Promise<boolean>;
    act(() => {
      loginResult = result.current.authActions.login('a@b.c', 'pw');
    });
    await act(async () => {
      await result.current.authActions.logout();
    });
    await act(async () => {
      resolveLogin({
        token: 'stale-token',
        user: { id: 'stale', name: 'Stale', email: 'a@b.c', role: 'Member' },
        state: { activeCoreId: 'c1' } as AppState,
      });
      expect(await loginResult).toBe(false);
    });

    expect(result.current.user).toBeNull();
    expect(result.current.state).toBeNull();
    expect(mockState.connectSpy).not.toHaveBeenCalledWith('stale-token');
  });

  it('ignores a registration response that finishes after logout', async () => {
    const { result } = renderHook(() => useRuangKitStore());
    let resolveRegister!: (value: { token: string; user: { id: string; name: string; email: string; role: 'Member' }; state: AppState }) => void;
    mockState.registerRequestSpy.mockReturnValueOnce(new Promise((resolve) => { resolveRegister = resolve; }));
    let registerResult!: Promise<boolean>;
    act(() => {
      registerResult = result.current.authActions.register('Alice', 'a@b.c', 'pw');
    });
    await act(async () => {
      await result.current.authActions.logout();
    });
    await act(async () => {
      resolveRegister({
        token: 'stale-register-token',
        user: { id: 'stale', name: 'Stale', email: 'a@b.c', role: 'Member' },
        state: { activeCoreId: 'c1' } as AppState,
      });
      expect(await registerResult).toBe(false);
    });
    expect(result.current.user).toBeNull();
    expect(mockState.connectSpy).not.toHaveBeenCalledWith('stale-register-token');
  });

  it('invalidates older overlapping auth requests and routes REST 401s through unauthorized handling', async () => {
    const { result } = renderHook(() => useRuangKitStore());
    let resolveOldLogin!: (value: { token: string; user: { id: string; name: string; email: string; role: 'Member' }; state: AppState }) => void;
    mockState.loginRequestSpy.mockReturnValueOnce(new Promise((resolve) => { resolveOldLogin = resolve; }));
    mockState.loginRequestSpy.mockResolvedValueOnce({
      token: 'new-token',
      user: { id: 'u1', name: 'Current', email: 'a@b.c', role: 'Member' },
      state: { activeCoreId: 'c1' } as AppState,
    });

    let oldResult!: Promise<boolean>;
    act(() => {
      oldResult = result.current.authActions.login('old@b.c', 'pw');
    });
    await act(async () => {
      expect(await result.current.authActions.login('new@b.c', 'pw')).toBe(true);
    });
    await act(async () => {
      resolveOldLogin({
        token: 'old-token',
        user: { id: 'old', name: 'Old', email: 'old@b.c', role: 'Member' },
        state: { activeCoreId: 'old-core' } as AppState,
      });
      expect(await oldResult).toBe(false);
    });
    expect(result.current.user?.name).toBe('Current');
    expect(result.current.state?.activeCoreId).toBe('c1');

    mockState.inspectCoreDbSpy.mockRejectedValueOnce(
      new ApiProblemError({ type: 't', title: 'Unauthorized', status: 401, detail: 'expired' })
    );
    await act(async () => {
      expect(await result.current.actions.inspectCoreDb('c1')).toBeNull();
    });
    expect(result.current.user).toBeNull();
    expect(result.current.state).toBeNull();
  });

  it('does not let a stale REST 401 log out a newer session', async () => {
    const { result } = renderHook(() => useRuangKitStore());
    const fakeState = { activeCoreId: 'c1' } as AppState;
    mockState.loginRequestSpy
      .mockResolvedValueOnce({ token: 'old-token', user: { id: 'old', name: 'Old', email: 'old@b.c', role: 'Member' }, state: fakeState })
      .mockResolvedValueOnce({ token: 'new-token', user: { id: 'new', name: 'New', email: 'new@b.c', role: 'Member' }, state: fakeState });
    await act(async () => {
      await result.current.authActions.login('old@b.c', 'pw');
    });

    let rejectOldInspect!: (error: Error) => void;
    mockState.inspectCoreDbSpy.mockReturnValueOnce(new Promise((_, reject) => { rejectOldInspect = reject; }));
    let inspectResult!: Promise<CoreDbInspection | null>;
    act(() => {
      inspectResult = result.current.actions.inspectCoreDb('c1');
    });
    await act(async () => {
      await result.current.authActions.login('new@b.c', 'pw');
    });
    await act(async () => {
      rejectOldInspect(new ApiProblemError({ type: 't', title: 'Unauthorized', status: 401, detail: 'expired' }));
      expect(await inspectResult).toBeNull();
    });
    expect(result.current.user?.name).toBe('New');
  });

  it('clears toast timers when dismissing a toast and unmounting', () => {
    vi.useFakeTimers();
    const clearTimeoutSpy = vi.spyOn(window, 'clearTimeout');
    const { result, unmount } = renderHook(() => useRuangKitStore());
    act(() => result.current.notifyFormError('Temporary'));
    const toastId = result.current.toasts[0].id;
    act(() => result.current.dismissToast(toastId));
    expect(clearTimeoutSpy).toHaveBeenCalled();
    act(() => result.current.notifyFormError('Temporary again'));
    unmount();
    expect(clearTimeoutSpy.mock.calls.length).toBeGreaterThan(1);
  });

});
