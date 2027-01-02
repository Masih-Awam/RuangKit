import { useEffect, useMemo, useRef, useState } from 'react';
import type { AppState, Device, TuyaCloudRequestUsage } from '@ruangkit/contracts';
import type { WsConnectionStatus } from '../../shared/infrastructure/wsClient.ts';

export const CLOUD_ACTION_TIMEOUT_MS = 20_000;

export interface PendingCommandRef {
  traceparent: string;
  prevSeq: number;
  coreId?: string;
  deadlineAt: number;
}

export interface CommandResultMatch {
  seq: number;
  action: string;
  traceparent: string;
  ok: boolean;
  problem?: { detail?: string; title?: string };
}

export function resolveTargetCore(
  state: AppState,
  coreId?: string
): { target?: AppState['cores'][number]; reason?: string } {
  const cores = Array.isArray(state.cores) ? state.cores : [];
  if (cores.length === 0) {
    return { reason: 'Add a Core first to sync Tuya Cloud.' };
  }
  const explicitId = coreId?.trim();
  const activeId = state.activeCoreId?.trim();
  const targetId = explicitId || activeId;
  if (!targetId) {
    if (cores.length === 1) {
      return { target: cores[0] };
    }
    return { reason: 'Select a target Core before syncing Tuya Cloud.' };
  }
  const target = cores.find((c) => c.id === targetId);
  if (!target) {
    return { reason: 'Target Core is unavailable or removed.' };
  }
  return { target };
}

export function isCoreOnlineForCloudAction(
  state: AppState,
  coreId?: string
): { online: boolean; reason?: string; core?: AppState['cores'][number] } {
  const { target, reason } = resolveTargetCore(state, coreId);
  if (!target) {
    return { online: false, reason };
  }
  if (target.status !== 'connected') {
    const label =
      target.status === 'error'
        ? 'unreachable (auth/identity error)'
        : target.status === 'unconfigured'
          ? 'not configured'
          : 'offline';
    return {
      online: false,
      reason: `${target.name || 'Core'} is ${label}. Restore Core connectivity before syncing.`,
      core: target,
    };
  }
  return { online: true, core: target };
}

export function getCoreCloudUsage(state: AppState, coreId?: string): TuyaCloudRequestUsage | undefined {
  const { target } = resolveTargetCore(state, coreId);
  if (!target) {
    return undefined;
  }
  if (target.tuyaStatus?.requestUsage) {
    return target.tuyaStatus.requestUsage;
  }
  const explicitId = coreId?.trim();
  const activeId = state.activeCoreId?.trim();
  if (!explicitId || explicitId === activeId) {
    return state.tuyaStatus?.requestUsage;
  }
  return undefined;
}

export function isCloudUsageGuardBlocked(usage?: TuyaCloudRequestUsage): boolean {
  if (!usage) return false;
  const retryBlocked = Boolean(
    usage.retryAfterUntil &&
      Number.isFinite(Date.parse(usage.retryAfterUntil)) &&
      Date.parse(usage.retryAfterUntil) > Date.now()
  );
  return Boolean(usage.exhaustedCode || usage.budget?.exhausted || retryBlocked);
}

export function isCloudUsageCooldown(usage?: TuyaCloudRequestUsage): boolean {
  if (!usage) return false;
  const cooldownMs = Math.max(0, (usage.refreshCooldownSeconds ?? 5) * 1000);
  const lastRefreshMs = usage.lastRefreshAt ? Date.parse(usage.lastRefreshAt) : NaN;
  return Number.isFinite(lastRefreshMs) && Date.now() - lastRefreshMs < cooldownMs;
}

export function getDeviceCloudRefreshGuard(
  state: AppState,
  device: Device,
  wsStatus: WsConnectionStatus
): { blocked: boolean; reason?: string } {
  if (wsStatus !== 'open') {
    return { blocked: true, reason: 'Server connection is not ready' };
  }
  const coreAvailability = isCoreOnlineForCloudAction(state, device.coreId);
  if (!coreAvailability.online) {
    return { blocked: true, reason: coreAvailability.reason };
  }
  const usage = getCoreCloudUsage(state, device.coreId);
  if (isCloudUsageGuardBlocked(usage) || isCloudUsageCooldown(usage)) {
    return { blocked: true, reason: 'Manual Cloud refresh cooldown/budget/rate guard active' };
  }
  return { blocked: false };
}

export function matchesPendingCommand(
  pending: PendingCommandRef,
  result: CommandResultMatch | null | undefined,
  action: string
): boolean {
  if (!result) return false;
  if (result.seq <= pending.prevSeq) return false;
  if (result.action !== action) return false;
  return Boolean(pending.traceparent && result.traceparent === pending.traceparent);
}

export function toPendingFlags(map: Record<string, PendingCommandRef>): Record<string, boolean> {
  const flags: Record<string, boolean> = {};
  for (const key of Object.keys(map)) {
    flags[key] = true;
  }
  return flags;
}

export function useCloudActionPending(params: {
  state: AppState;
  wsStatus: WsConnectionStatus;
  commandResult: CommandResultMatch | null;
  onSyncCloud?: (coreId?: string) => string | void;
  onRefreshCloudDevice?: (deviceId: string, force?: boolean) => string | void;
}) {
  const { state, wsStatus, commandResult, onSyncCloud, onRefreshCloudDevice } = params;
  const [cloudRefreshPending, setCloudRefreshPending] = useState<Record<string, PendingCommandRef>>({});
  const [cloudSyncPending, setCloudSyncPending] = useState<PendingCommandRef | null>(null);
  const syncInFlightRef = useRef(false);
  const refreshInFlightRef = useRef<Set<string>>(new Set());
  const cloudSyncing = Boolean(cloudSyncPending);
  const cloudRefreshFlags = useMemo(() => toPendingFlags(cloudRefreshPending), [cloudRefreshPending]);

  const activeCoreAvailability = isCoreOnlineForCloudAction(state, state.activeCoreId);
  const cloudUsage = getCoreCloudUsage(state, state.activeCoreId);
  const cloudGuardBlocked = isCloudUsageGuardBlocked(cloudUsage);

  useEffect(() => {
    syncInFlightRef.current = Boolean(cloudSyncPending);
  }, [cloudSyncPending]);

  useEffect(() => {
    refreshInFlightRef.current = new Set(Object.keys(cloudRefreshPending));
  }, [cloudRefreshPending]);

  // Correlated terminal response cleanup (F16, F20)
  useEffect(() => {
    if (!commandResult) return;
    if (cloudSyncPending && matchesPendingCommand(cloudSyncPending, commandResult, 'tuya:cloud:sync')) {
      setCloudSyncPending(null);
    }
    const entries = Object.entries(cloudRefreshPending);
    if (entries.length > 0) {
      const remaining: Record<string, PendingCommandRef> = {};
      let changed = false;
      for (const [deviceId, ref] of entries) {
        if (matchesPendingCommand(ref, commandResult, 'tuya:cloud:refresh')) {
          changed = true;
        } else {
          remaining[deviceId] = ref;
        }
      }
      if (changed) {
        setCloudRefreshPending(remaining);
      }
    }
  }, [cloudRefreshPending, cloudSyncPending, commandResult]);

  // Per-operation Core availability & WS disconnect cleanup (F19)
  useEffect(() => {
    if (wsStatus !== 'open') {
      setCloudSyncPending((prev) => (prev === null ? prev : null));
      setCloudRefreshPending((prev) => (Object.keys(prev).length === 0 ? prev : {}));
      return;
    }
    if (cloudSyncPending && !isCoreOnlineForCloudAction(state, cloudSyncPending.coreId).online) {
      setCloudSyncPending(null);
    }
    const entries = Object.entries(cloudRefreshPending);
    if (entries.length > 0) {
      const remaining: Record<string, PendingCommandRef> = {};
      let changed = false;
      for (const [deviceId, ref] of entries) {
        if (isCoreOnlineForCloudAction(state, ref.coreId).online) {
          remaining[deviceId] = ref;
        } else {
          changed = true;
        }
      }
      if (changed) {
        setCloudRefreshPending(remaining);
      }
    }
  }, [cloudRefreshPending, cloudSyncPending, state, wsStatus]);

  // Independent earliest-deadline expiration (F18)
  useEffect(() => {
    const deadlines: number[] = [];
    if (cloudSyncPending) deadlines.push(cloudSyncPending.deadlineAt);
    for (const ref of Object.values(cloudRefreshPending)) {
      deadlines.push(ref.deadlineAt);
    }
    if (deadlines.length === 0) return;

    const earliest = Math.min(...deadlines);
    const delayMs = Math.max(0, earliest - Date.now());
    const timer = window.setTimeout(() => {
      const now = Date.now();
      setCloudSyncPending((prev) => (prev && prev.deadlineAt <= now ? null : prev));
      setCloudRefreshPending((prev) => {
        const remaining: Record<string, PendingCommandRef> = {};
        let changed = false;
        for (const [deviceId, ref] of Object.entries(prev)) {
          if (ref.deadlineAt <= now) {
            changed = true;
          } else {
            remaining[deviceId] = ref;
          }
        }
        return changed ? remaining : prev;
      });
    }, delayMs);
    return () => window.clearTimeout(timer);
  }, [cloudRefreshPending, cloudSyncPending]);

  const triggerCloudRefresh = (device: Device) => {
    if (!onRefreshCloudDevice || cloudRefreshPending[device.id] || refreshInFlightRef.current.has(device.id)) return;
    if (getDeviceCloudRefreshGuard(state, device, wsStatus).blocked) return;
    const { target } = resolveTargetCore(state, device.coreId);
    if (!target) return;
    const prevSeq = commandResult?.seq ?? 0;
    let traceparent: string | void;
    try {
      traceparent = onRefreshCloudDevice(device.id);
    } catch {
      return;
    }
    if (typeof traceparent !== 'string' || !traceparent.trim()) return;
    refreshInFlightRef.current.add(device.id);
    setCloudRefreshPending((prev) => ({
      ...prev,
      [device.id]: {
        traceparent,
        prevSeq,
        coreId: target.id,
        deadlineAt: Date.now() + CLOUD_ACTION_TIMEOUT_MS,
      },
    }));
  };

  const triggerCloudSync = () => {
    if (!onSyncCloud || cloudSyncPending || syncInFlightRef.current) return;
    if (wsStatus !== 'open' || !activeCoreAvailability.online || !activeCoreAvailability.core) return;
    if (cloudGuardBlocked || isCloudUsageCooldown(cloudUsage)) return;
    const targetCoreId = activeCoreAvailability.core.id;
    const prevSeq = commandResult?.seq ?? 0;
    let traceparent: string | void;
    try {
      traceparent = onSyncCloud(targetCoreId);
    } catch {
      return;
    }
    if (typeof traceparent !== 'string' || !traceparent.trim()) return;
    syncInFlightRef.current = true;
    setCloudSyncPending({
      traceparent,
      prevSeq,
      coreId: targetCoreId,
      deadlineAt: Date.now() + CLOUD_ACTION_TIMEOUT_MS,
    });
  };

  return {
    cloudSyncing,
    cloudRefreshFlags,
    cloudUsage,
    cloudGuardBlocked,
    activeCoreAvailability,
    triggerCloudRefresh,
    triggerCloudSync,
  };
}
