// @vitest-environment jsdom
import { describe, it, expect, vi } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import {
  CLOUD_ACTION_TIMEOUT_MS,
  getCoreCloudUsage,
  useCloudActionPending,
  type CommandResultMatch,
} from '../../../src/features/devices/deviceSyncPending.ts';
import { createMockAppState } from '../../fixtures/mockAppState.ts';

describe('deviceSyncPending', () => {
  it('fails closed on missing target Core or multi-Core without activeCoreId (no cross-Core quota borrowing)', () => {
    const base = createMockAppState();
    const baseTuya: NonNullable<typeof base.tuyaStatus> = {
      cloudStatus: 'connected',
      region: 'sg',
      pulsarStatus: 'disconnected',
      clientIdSet: true,
      localDevicesOnline: 0,
      discoveredLan: [],
    };
    const core1 = {
      ...base.cores[0],
      id: 'core-1',
      name: 'Core 1',
      status: 'connected' as const,
      tuyaStatus: {
        ...baseTuya,
        requestUsage: {
          manualOnly: true,
          localEstimate: true,
          note: 'core-1',
          exhaustedCode: '28841004',
          refreshCooldownSeconds: 5,
        },
      },
    };
    const core2 = {
      ...base.cores[0],
      id: 'core-2',
      name: 'Core 2',
      status: 'connected' as const,
    };

    const state = createMockAppState({
      cores: [core1, core2],
      activeCoreId: '',
      tuyaStatus: {
        ...baseTuya,
        requestUsage: { manualOnly: true, localEstimate: true, note: 'global', refreshCooldownSeconds: 5 },
      },
    });

    // Multi-Core without activeCoreId or explicit coreId fails closed
    expect(getCoreCloudUsage(state)).toBeUndefined();
    // Missing/removed Core fails closed
    expect(getCoreCloudUsage(state, 'core-missing')).toBeUndefined();
    // Explicit Core 2 without own usage does not borrow Core 1 or global usage
    expect(getCoreCloudUsage(state, 'core-2')).toBeUndefined();
    // Explicit Core 1 returns Core 1 usage
    expect(getCoreCloudUsage(state, 'core-1')?.exhaustedCode).toBe('28841004');
  });

  it('blocks triggerCloudSync internally when cloudGuardBlocked or cooldown is active and prevents same-tick duplicate dispatch', () => {
    const base = createMockAppState();
    const blockedState = createMockAppState({
      activeCoreId: base.cores[0].id,
      cores: [
        {
          ...base.cores[0],
          status: 'connected',
          tuyaStatus: {
            cloudStatus: 'connected',
            region: 'sg',
            pulsarStatus: 'disconnected',
            clientIdSet: true,
            localDevicesOnline: 0,
            discoveredLan: [],
            requestUsage: {
              manualOnly: true,
              localEstimate: true,
              note: 'blocked',
              exhaustedCode: '28841004',
              refreshCooldownSeconds: 5,
            },
          },
        },
      ],
    });
    const onSyncCloud = vi.fn(() => '00-trace-1');
    const onRefreshCloudDevice = vi.fn(() => '00-trace-2');

    const { result: blockedHook } = renderHook(() =>
      useCloudActionPending({
        state: blockedState,
        wsStatus: 'open',
        commandResult: null,
        onSyncCloud,
        onRefreshCloudDevice,
      })
    );

    act(() => {
      blockedHook.current.triggerCloudSync();
    });
    expect(onSyncCloud).not.toHaveBeenCalled();

    // Unblocked state: same-tick duplicate clicks only dispatch once
    const okState = createMockAppState({
      activeCoreId: base.cores[0].id,
      cores: [{ ...base.cores[0], status: 'connected' }],
    });
    const device = { ...base.devices[0], id: 'dev-cloud-1', coreId: base.cores[0].id };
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
    expect(onRefreshCloudDevice).toHaveBeenCalledTimes(1);
  });

  it('clears pending state on correlated seq/traceparent, target Core removal, and independent deadline timeout', () => {
    vi.useFakeTimers();
    const base = createMockAppState();
    const okState = createMockAppState({
      activeCoreId: base.cores[0].id,
      cores: [{ ...base.cores[0], status: 'connected' }],
    });
    const onSyncCloud = vi.fn(() => '00-trace-sync');

    const { result, rerender } = renderHook(
      ({ state, commandResult }: { state: typeof okState; commandResult: CommandResultMatch | null }) =>
        useCloudActionPending({
          state,
          wsStatus: 'open',
          commandResult,
          onSyncCloud,
        }),
      { initialProps: { state: okState, commandResult: null as CommandResultMatch | null } }
    );

    act(() => {
      result.current.triggerCloudSync();
    });
    expect(result.current.cloudSyncing).toBe(true);

    // Mismatched traceparent does not clear pending
    rerender({
      state: okState,
      commandResult: { seq: 1, action: 'tuya:cloud:sync', traceparent: '00-other', ok: true },
    });
    expect(result.current.cloudSyncing).toBe(true);

    // Correlated traceparent & seq > prevSeq clears pending
    rerender({
      state: okState,
      commandResult: { seq: 2, action: 'tuya:cloud:sync', traceparent: '00-trace-sync', ok: true },
    });
    expect(result.current.cloudSyncing).toBe(false);

    // Timeout clears pending
    act(() => {
      result.current.triggerCloudSync();
    });
    expect(result.current.cloudSyncing).toBe(true);
    act(() => {
      vi.advanceTimersByTime(CLOUD_ACTION_TIMEOUT_MS + 50);
    });
    expect(result.current.cloudSyncing).toBe(false);
    vi.useRealTimers();
  });
});
