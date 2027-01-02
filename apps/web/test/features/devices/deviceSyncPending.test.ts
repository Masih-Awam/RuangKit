// @vitest-environment jsdom
import { describe, it, expect, vi } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import {
  CLOUD_ACTION_TIMEOUT_MS,
  getCoreCloudUsage,
  isCoreOnlineForCloudAction,
  useCloudActionPending,
  type CommandResultMatch,
} from '../../../src/features/devices/deviceSyncPending.ts';
import { createMockAppState } from '../../fixtures/mockAppState.ts';

describe('deviceSyncPending', () => {
  it('blocks ambiguous multi-Core dispatch for both sync and refresh while preserving valid single-Core behavior', () => {
    const base = createMockAppState();
    const core1 = { ...base.cores[0], id: 'core-1', name: 'Core 1', status: 'connected' as const };
    const core2 = { ...base.cores[0], id: 'core-2', name: 'Core 2', status: 'connected' as const };
    const ambiguousState = createMockAppState({
      cores: [core1, core2],
      activeCoreId: '',
    });
    const deviceWithoutCore = { ...base.devices[0], id: 'dev-ambiguous', coreId: undefined };

    expect(isCoreOnlineForCloudAction(ambiguousState).online).toBe(false);
    expect(getCoreCloudUsage(ambiguousState)).toBeUndefined();

    const onSyncCloud = vi.fn(() => '00-trace-ambig');
    const onRefreshCloudDevice = vi.fn(() => '00-trace-ambig-ref');
    const { result: ambigHook } = renderHook(() =>
      useCloudActionPending({
        state: ambiguousState,
        wsStatus: 'open',
        commandResult: null,
        onSyncCloud,
        onRefreshCloudDevice,
      })
    );

    act(() => {
      ambigHook.current.triggerCloudSync();
      ambigHook.current.triggerCloudRefresh(deviceWithoutCore);
    });
    expect(onSyncCloud).not.toHaveBeenCalled();
    expect(onRefreshCloudDevice).not.toHaveBeenCalled();
    expect(ambigHook.current.cloudSyncing).toBe(false);

    // Valid single-Core without explicit activeCoreId still dispatches with core1.id
    const singleCoreState = createMockAppState({ cores: [core1], activeCoreId: '' });
    const { result: singleHook } = renderHook(() =>
      useCloudActionPending({
        state: singleCoreState,
        wsStatus: 'open',
        commandResult: null,
        onSyncCloud,
      })
    );
    act(() => {
      singleHook.current.triggerCloudSync();
    });
    expect(onSyncCloud).toHaveBeenCalledWith('core-1');
    expect(singleHook.current.cloudSyncing).toBe(true);
  });

  it('blocks triggerCloudSync and triggerCloudRefresh on exhausted budget, exhaustedCode, and cooldown, and prevents same-tick duplicate dispatch', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2027-01-02T11:00:00.000Z'));
    const base = createMockAppState();
    const baseTuya: NonNullable<typeof base.tuyaStatus> = {
      cloudStatus: 'connected',
      region: 'sg',
      pulsarStatus: 'disconnected',
      clientIdSet: true,
      localDevicesOnline: 0,
      discoveredLan: [],
    };
    const onSyncCloud = vi.fn(() => '00-trace-1');
    const onRefreshCloudDevice = vi.fn(() => '00-trace-2');
    const device = { ...base.devices[0], id: 'dev-cloud-1', coreId: base.cores[0].id };

    // 1. Exhausted daily budget (budget.exhausted: true) blocks sync & refresh
    const exhaustedBudgetState = createMockAppState({
      activeCoreId: base.cores[0].id,
      cores: [
        {
          ...base.cores[0],
          status: 'connected',
          tuyaStatus: {
            ...baseTuya,
            requestUsage: {
              manualOnly: true,
              localEstimate: true,
              note: 'budget exhausted',
              budget: { dailyLimit: 100, used: 100, remaining: 0, exhausted: true },
              refreshCooldownSeconds: 5,
            },
          },
        },
      ],
    });
    const { result: budgetHook } = renderHook(() =>
      useCloudActionPending({
        state: exhaustedBudgetState,
        wsStatus: 'open',
        commandResult: null,
        onSyncCloud,
        onRefreshCloudDevice,
      })
    );
    act(() => {
      budgetHook.current.triggerCloudSync();
      budgetHook.current.triggerCloudRefresh(device);
    });
    expect(onSyncCloud).not.toHaveBeenCalled();
    expect(onRefreshCloudDevice).not.toHaveBeenCalled();

    // 2. Vendor exhaustedCode blocks sync & refresh
    const exhaustedCodeState = createMockAppState({
      activeCoreId: base.cores[0].id,
      cores: [
        {
          ...base.cores[0],
          status: 'connected',
          tuyaStatus: {
            ...baseTuya,
            requestUsage: {
              manualOnly: true,
              localEstimate: true,
              note: 'exhausted code',
              exhaustedCode: '28841004',
              refreshCooldownSeconds: 5,
            },
          },
        },
      ],
    });
    const { result: codeHook } = renderHook(() =>
      useCloudActionPending({
        state: exhaustedCodeState,
        wsStatus: 'open',
        commandResult: null,
        onSyncCloud,
        onRefreshCloudDevice,
      })
    );
    act(() => {
      codeHook.current.triggerCloudSync();
      codeHook.current.triggerCloudRefresh(device);
    });
    expect(onSyncCloud).not.toHaveBeenCalled();
    expect(onRefreshCloudDevice).not.toHaveBeenCalled();

    // 3. Cooldown window blocks sync & refresh
    const cooldownState = createMockAppState({
      activeCoreId: base.cores[0].id,
      cores: [
        {
          ...base.cores[0],
          status: 'connected',
          tuyaStatus: {
            ...baseTuya,
            requestUsage: {
              manualOnly: true,
              localEstimate: true,
              note: 'cooldown',
              lastRefreshAt: '2027-01-02T10:59:58.000Z',
              refreshCooldownSeconds: 5,
            },
          },
        },
      ],
    });
    const cooldownHookState = createMockAppState({
      activeCoreId: base.cores[0].id,
      cores: [
        {
          ...base.cores[0],
          status: 'connected',
          tuyaStatus: {
            ...baseTuya,
            requestUsage: {
              manualOnly: true,
              localEstimate: true,
              note: 'cooldown',
              lastRefreshAt: '2027-01-02T10:59:58.000Z',
              refreshCooldownSeconds: 5,
            },
          },
        },
      ],
    });

    const { result: cooldownHook } = renderHook(() =>
      useCloudActionPending({
        state: cooldownHookState,
        wsStatus: 'open',
        commandResult: null,
        onSyncCloud,
        onRefreshCloudDevice,
      })
    );

    act(() => {
      cooldownHook.current.triggerCloudSync();
      cooldownHook.current.triggerCloudRefresh(device);
    });
    expect(onSyncCloud).not.toHaveBeenCalled();
    expect(onRefreshCloudDevice).not.toHaveBeenCalled();

    // Unblocked state: same-tick duplicate clicks only dispatch once
    const okState = createMockAppState({
      activeCoreId: base.cores[0].id,
      cores: [{ ...base.cores[0], status: 'connected' }],
    });
    const { result: okHook } = renderHook(() =>
      useCloudActionPending({
        state: okState,
        wsStatus: 'open',
        commandResult: null,
        onSyncCloud,
        onRefreshCloudDevice,
      })
    );

    act(() => {
      okHook.current.triggerCloudSync();
      okHook.current.triggerCloudSync();
      okHook.current.triggerCloudRefresh(device);
      okHook.current.triggerCloudRefresh(device);
    });
    expect(onSyncCloud).toHaveBeenCalledTimes(1);
    expect(onSyncCloud).toHaveBeenCalledWith(base.cores[0].id);
    expect(onRefreshCloudDevice).toHaveBeenCalledTimes(1);
    vi.useRealTimers();
  });

  it('clears pending on correlated failure/late-result boundaries, target Core removal, and staggered independent deadlines', () => {
    vi.useFakeTimers();
    const base = createMockAppState();
    const core1 = { ...base.cores[0], id: 'core-1', name: 'Core 1', status: 'connected' as const };
    const core2 = { ...base.cores[0], id: 'core-2', name: 'Core 2', status: 'connected' as const };
    const twoCoreState = createMockAppState({ activeCoreId: 'core-1', cores: [core1, core2] });
    const dev1 = { ...base.devices[0], id: 'dev-1', coreId: 'core-1' };
    const dev2 = { ...base.devices[0], id: 'dev-2', coreId: 'core-2' };

    let seqCounter = 0;
    const onSyncCloud = vi.fn(() => `00-trace-sync-${++seqCounter}`);
    const onRefreshCloudDevice = vi.fn((id: string) => `00-trace-ref-${id}-${++seqCounter}`);

    const { result, rerender } = renderHook(
      ({ state, commandResult }: { state: typeof twoCoreState; commandResult: CommandResultMatch | null }) =>
        useCloudActionPending({
          state,
          wsStatus: 'open',
          commandResult,
          onSyncCloud,
          onRefreshCloudDevice,
        }),
      { initialProps: { state: twoCoreState, commandResult: null as CommandResultMatch | null } }
    );

    // Start sync on core-1 and refresh on dev-1 (core-1)
    act(() => {
      result.current.triggerCloudSync();
      result.current.triggerCloudRefresh(dev1);
    });
    // Advance 5s and start refresh on dev-2 (core-2) for staggered independent deadline
    act(() => {
      vi.advanceTimersByTime(5_000);
      result.current.triggerCloudRefresh(dev2);
    });
    expect(result.current.cloudSyncing).toBe(true);
    expect(result.current.cloudRefreshFlags['dev-1']).toBe(true);
    expect(result.current.cloudRefreshFlags['dev-2']).toBe(true);

    // Late result (seq <= prevSeq) and mismatched traceparent do NOT clear pending
    rerender({
      state: twoCoreState,
      commandResult: { seq: 0, action: 'tuya:cloud:sync', traceparent: '00-trace-sync-1', ok: true },
    });
    expect(result.current.cloudSyncing).toBe(true);

    // Correlated failure (ok: false, seq > prevSeq) clears sync pending
    rerender({
      state: twoCoreState,
      commandResult: { seq: 1, action: 'tuya:cloud:sync', traceparent: '00-trace-sync-1', ok: false, problem: { detail: 'rate limited' } },
    });
    expect(result.current.cloudSyncing).toBe(false);

    // Staggered independent deadlines: at +15_100ms (total 20.1s for dev-1, 15.1s for dev-2), dev-1 expires while dev-2 stays pending
    act(() => {
      vi.advanceTimersByTime(CLOUD_ACTION_TIMEOUT_MS - 4_900);
    });
    expect(result.current.cloudRefreshFlags['dev-1']).toBeUndefined();
    expect(result.current.cloudRefreshFlags['dev-2']).toBe(true);

    // At +5_000ms more (total 20.1s for dev-2), dev-2 expires
    act(() => {
      vi.advanceTimersByTime(5_000);
    });
    expect(result.current.cloudRefreshFlags['dev-2']).toBeUndefined();

    // Removing core-1 clears dev-1 pending while keeping dev-2 (core-2) pending
    act(() => {
      result.current.triggerCloudRefresh(dev1);
      result.current.triggerCloudRefresh(dev2);
    });
    expect(result.current.cloudRefreshFlags['dev-1']).toBe(true);
    expect(result.current.cloudRefreshFlags['dev-2']).toBe(true);
    rerender({
      state: createMockAppState({ activeCoreId: 'core-2', cores: [core2] }),
      commandResult: { seq: 1, action: 'tuya:cloud:sync', traceparent: '00-trace-sync-1', ok: false },
    });
    expect(result.current.cloudRefreshFlags['dev-1']).toBeUndefined();
    expect(result.current.cloudRefreshFlags['dev-2']).toBe(true);
    vi.useRealTimers();
  });
});
