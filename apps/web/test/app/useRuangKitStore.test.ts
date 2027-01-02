// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import { StrictMode } from 'react';
import type { AppState, CoreDbInspection } from '@ruangkit/contracts';
import type { WsClientCallbacks } from '../../src/shared/infrastructure/wsClient.ts';
import type { NexusDevicePollResponse, NexusDeviceStartResponse, AuthResponse } from '../../src/shared/infrastructure/authClient.ts';

const mockState = {
  wsCallbacks: null as WsClientCallbacks | null,
  connectSpy: vi.fn<(token: string) => void>(),
  disconnectSpy: vi.fn<() => void>(),
  sendCommandSpy: vi.fn<(action: string, data?: Record<string, unknown>) => void>(),
  startDeviceSpy: vi.fn<() => Promise<NexusDeviceStartResponse>>(),
  pollDeviceSpy: vi.fn<(txId: string) => Promise<NexusDevicePollResponse>>(),
  cancelDeviceSpy: vi.fn<(txId: string) => Promise<void>>(async () => {}),
  fetchWorkspacesSpy: vi.fn(async () => ({ workspaces: [], pendingInvitations: [] })),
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
    startNexusDeviceRequest: () => mockState.startDeviceSpy(),
    pollNexusDeviceRequest: (txId: string) => mockState.pollDeviceSpy(txId),
    cancelNexusDeviceRequest: (txId: string) => mockState.cancelDeviceSpy(txId),
    fetchWorkspacesRequest: () => mockState.fetchWorkspacesSpy(),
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

    // Nexus SSO start failure + clearAuthError
    mockState.startDeviceSpy.mockRejectedValueOnce(
      new ApiProblemError({ type: 't', title: 'Unavailable', status: 503, detail: 'nexus down', traceId: 't1' })
    );
    await act(async () => {
      await result.current.authActions.startNexusSignIn();
    });
    expect(result.current.authProblem?.status).toBe(503);
    act(() => {
      result.current.authActions.clearAuthError();
    });
    expect(result.current.authProblem).toBeNull();

    // Nexus SSO start + poll complete + cancel
    const fakeState = { activeCoreId: 'c1' } as AppState;
    mockState.startDeviceSpy.mockResolvedValueOnce({
      transactionId: 'tx-1',
      userCode: 'ABCD-1234',
      verificationUri: 'https://masihawam.com/oidc/device',
      expiresAt: new Date(Date.now() + 120_000).toISOString(),
      expiresIn: 120,
      intervalSeconds: 2,
    });
    mockState.pollDeviceSpy.mockResolvedValueOnce({
      status: 'complete',
      token: 'jwt-nexus',
      user: { id: 'u1', name: 'Alice', email: 'a@b.c', role: 'Member' },
      state: fakeState,
    });
    await act(async () => {
      await result.current.authActions.startNexusSignIn();
    });
    expect(result.current.devicePairing?.userCode).toBe('ABCD-1234');
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2100);
    });
    expect(mockState.connectSpy).toHaveBeenCalledWith('jwt-nexus');

    // Workspace switch
    act(() => {
      result.current.workspaceActions.switchWorkspace('ws-shared');
    });
    expect(mockState.sendCommandSpy).toHaveBeenCalledWith('workspace:select', { workspaceId: 'ws-shared' });

    // WS callbacks
    act(() => {
      mockState.wsCallbacks!.onStatus('open');
      mockState.wsCallbacks!.onState(fakeState);
      mockState.wsCallbacks!.onCommandOk?.('core:add', 'tp');
      mockState.wsCallbacks!.onCommandOk?.('device:toggle', 'tp');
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

    // onUnauthorized clears session when refresh fails
    mockState.refreshRequestSpy.mockRejectedValueOnce(new Error('expired'));
    await act(async () => {
      mockState.wsCallbacks!.onUnauthorized();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(result.current.user).toBeNull();

    // Re-authenticate via Nexus and logout with active token
    mockState.startDeviceSpy.mockResolvedValueOnce({
      transactionId: 'tx-2',
      userCode: 'EFGH-5678',
      verificationUri: 'https://masihawam.com/oidc/device',
      expiresAt: new Date(Date.now() + 120_000).toISOString(),
      expiresIn: 120,
      intervalSeconds: 2,
    });
    mockState.pollDeviceSpy.mockResolvedValueOnce({
      status: 'complete',
      token: 'jwt-2',
      user: { id: 'u1', name: 'Alice', email: 'a@b.c', role: 'Member' },
      state: fakeState,
    });
    await act(async () => {
      await result.current.authActions.startNexusSignIn();
      await vi.advanceTimersByTimeAsync(2100);
    });
    await act(async () => {
      await result.current.authActions.logout();
    });
    expect(mockState.logoutRequestSpy).toHaveBeenCalledWith('jwt-2');

    unmount();
    expect(mockState.disconnectSpy).toHaveBeenCalled();
  });

  it('cancels pending Nexus pairing and handles stale REST 401 cleanly', async () => {
    const { result } = renderHook(() => useRuangKitStore());
    mockState.startDeviceSpy.mockResolvedValueOnce({
      transactionId: 'tx-cancel',
      userCode: 'WXYZ-9999',
      verificationUri: 'https://masihawam.com/oidc/device',
      expiresAt: new Date(Date.now() + 120_000).toISOString(),
      expiresIn: 120,
      intervalSeconds: 5,
    });
    await act(async () => {
      await result.current.authActions.startNexusSignIn();
    });
    expect(result.current.devicePairing?.transactionId).toBe('tx-cancel');
    await act(async () => {
      await result.current.authActions.cancelNexusSignIn();
    });
    expect(mockState.cancelDeviceSpy).toHaveBeenCalledWith('tx-cancel');
    expect(result.current.devicePairing).toBeNull();

    // REST 401 routes through unauthorized handling
    const fakeState = { activeCoreId: 'c1' } as AppState;
    mockState.refreshRequestSpy.mockResolvedValueOnce({
      token: 'jwt-active',
      user: { id: 'u1', name: 'Current', email: 'a@b.c', role: 'Member' },
      state: fakeState,
    });
    const { result: authed } = renderHook(() => useRuangKitStore());
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });
    expect(authed.current.user?.name).toBe('Current');

    mockState.inspectCoreDbSpy.mockRejectedValueOnce(
      new ApiProblemError({ type: 't', title: 'Unauthorized', status: 401, detail: 'expired' })
    );
    await act(async () => {
      expect(await authed.current.actions.inspectCoreDb('c1')).toBeNull();
    });
    expect(authed.current.user).toBeNull();
    expect(authed.current.state).toBeNull();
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

  it('emits deduplicated Core disconnect and recovery toasts without initial hydration spam', async () => {
    const connectedState = {
      activeCoreId: 'c1',
      cores: [{ id: 'c1', name: 'Orange Pi Core', status: 'connected' }],
    } as unknown as AppState;
    mockState.refreshRequestSpy.mockResolvedValueOnce({
      token: 'jwt-active',
      user: { id: 'u1', name: 'Current', email: 'a@b.c', role: 'Member' },
      state: connectedState,
    });
    const { result } = renderHook(() => useRuangKitStore());
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });

    // Initial hydration of an already-connected Core produces zero toasts.
    act(() => {
      mockState.wsCallbacks?.onState?.(connectedState);
    });
    expect(result.current.toasts).toHaveLength(0);

    // Transition connected -> disconnected emits one Core offline toast.
    const offlineState: AppState = {
      ...connectedState,
      cores: [{ ...connectedState.cores[0], status: 'disconnected', error: 'Timeout' }],
    };
    act(() => {
      mockState.wsCallbacks?.onState?.(offlineState);
    });
    expect(result.current.toasts).toHaveLength(1);
    expect(result.current.toasts[0]?.title).toBe('Core offline');

    // Repeated offline snapshot does not duplicate the toast.
    act(() => {
      mockState.wsCallbacks?.onState?.(offlineState);
    });
    expect(result.current.toasts).toHaveLength(1);

    // Recovery disconnected -> connected emits Core reconnected toast.
    act(() => {
      mockState.wsCallbacks?.onState?.(connectedState);
    });
    expect(result.current.toasts[0]?.title).toBe('Core reconnected');
  });

  it('preserves actionable 502 Upstream Core Error title and detail instead of masking as Server Error', async () => {
    mockState.refreshRequestSpy.mockResolvedValueOnce({
      token: 'jwt-active',
      user: { id: 'u1', email: 'a@b.c', name: 'A', role: 'Member' },
      state: { activeCoreId: 'c1', cores: [] } as unknown as AppState,
    });
    const { result } = renderHook(() => useRuangKitStore());
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });

    act(() => {
      mockState.wsCallbacks?.onProblem?.(
        {
          type: 'https://ruangkit.io/problems/upstream-core-error',
          title: 'Upstream Core Error',
          status: 502,
          detail: 'Core "Home" HTTP 502 on /api/v1/tuya/cloud/sync: Direct Core HTTP origin is unreachable.',
          traceId: '9890d784',
        },
        '00-9890d784388afb225f4a5aec568c0170-df1cc60eb8ecad8b-01',
        'tuya:cloud:sync'
      );
    });

    expect(result.current.toasts[0]).toMatchObject({
      tone: 'error',
      title: 'Upstream Core Error',
      traceId: '9890d784',
    });
    expect(result.current.toasts[0]?.message).toContain('Direct Core HTTP origin is unreachable.');

    // Generic 500 internal-error still masks as Server Error
    act(() => {
      mockState.wsCallbacks?.onProblem?.(
        {
          type: 'https://ruangkit.io/problems/internal-error',
          title: 'Server Error',
          status: 500,
          detail: 'Internal service error. Check server logs using Trace ID.',
          traceId: 'abcd1234',
        },
        '00-abcd1234388afb225f4a5aec568c0170-df1cc60eb8ecad8b-01',
        'device:toggle'
      );
    });
    expect(result.current.toasts[0]).toMatchObject({
      tone: 'error',
      title: 'Server Error',
      traceId: 'abcd1234',
    });
  });

  it('recovers from 401 via single-flight refresh without replaying non-idempotent commands, and signs out if refresh fails (#33)', async () => {
    const baseState = { activeCoreId: 'c1', cores: [] } as unknown as AppState;
    mockState.refreshRequestSpy.mockResolvedValueOnce({
      token: 'jwt-initial',
      user: { id: 'u1', email: 'a@b.c', name: 'A', role: 'Member' },
      state: baseState,
    });
    const { result } = renderHook(() => useRuangKitStore());
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });
    expect(result.current.token).toBe('jwt-initial');

    // Simulate Add Core with expired access token + concurrent 401s (WS 401 + REST 401)
    let resolveRefresh!: (v: AuthResponse) => void;
    mockState.refreshRequestSpy.mockImplementationOnce(
      () => new Promise<AuthResponse>((resolve) => { resolveRefresh = resolve; })
    );
    mockState.inspectCoreDbSpy
      .mockRejectedValueOnce(new ApiProblemError({ type: 't', title: 'Unauthorized', status: 401, detail: 'expired' }))
      .mockResolvedValueOnce({ dbPath: '', sizeBytes: 0, tables: [], activeTable: 'core_logs', rows: [] });

    act(() => {
      result.current.actions.addCore({ name: 'Home', transportMode: 'http', url: 'https://core.test', token: 'tok' });
    });
    const callsAfterAddCore = mockState.sendCommandSpy.mock.calls.length;
    const refreshCallsBefore = mockState.refreshRequestSpy.mock.calls.length;

    let dbPromise!: Promise<unknown>;
    act(() => {
      mockState.wsCallbacks?.onUnauthorized();
      dbPromise = result.current.actions.inspectCoreDb('c1');
    });
    expect(mockState.refreshRequestSpy.mock.calls.length - refreshCallsBefore).toBe(1);

    await act(async () => {
      resolveRefresh({
        token: 'jwt-refreshed',
        user: { id: 'u1', email: 'a@b.c', name: 'A', role: 'Member' },
        state: baseState,
      });
      await dbPromise;
    });
    expect(result.current.token).toBe('jwt-refreshed');
    expect(mockState.connectSpy).toHaveBeenCalledWith('jwt-refreshed');
    expect(mockState.sendCommandSpy.mock.calls.length).toBe(callsAfterAddCore);
    expect(mockState.inspectCoreDbSpy).toHaveBeenLastCalledWith('jwt-refreshed', 'c1', 'core_logs', 25, undefined);
    expect(result.current.toasts.some((t) => t.title === 'Session ended')).toBe(false);

    // If refresh fails (revoked/expired refresh cookie), genuinely sign out
    mockState.refreshRequestSpy.mockRejectedValueOnce(new Error('Refresh revoked'));
    await act(async () => {
      mockState.wsCallbacks?.onUnauthorized();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(result.current.token).toBeNull();
    expect(result.current.user).toBeNull();
    expect(result.current.toasts[0]?.title).toBe('Session ended');
  });

});
