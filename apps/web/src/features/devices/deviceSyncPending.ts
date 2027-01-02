import { useEffect, useMemo, useRef, useState } from 'react';
import type { AppState, Device } from '@ruangkit/contracts';
import type { WsConnectionStatus } from '../../shared/infrastructure/wsClient.ts';

export interface PendingCommandRef {
  traceparent: string;
  prevSeq: number;
  coreId?: string;
}

export interface CommandResultMatch {
  seq: number;
  action: string;
  traceparent: string;
  ok: boolean;
  problem?: { detail?: string; title?: string };
}

export function isCoreOnlineForCloudAction(
  state: AppState,
  coreId?: string
): { online: boolean; reason?: string } {
  const cores = Array.isArray(state.cores) ? state.cores : [];
  if (cores.length === 0) {
    return { online: true };
  }
  const target =
    (coreId ? cores.find((c) => c.id === coreId) : undefined) ??
    cores.find((c) => c.id === state.activeCoreId) ??
    cores[0];
  if (!target) {
    return { online: false, reason: 'Add a Core first to sync Tuya Cloud.' };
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
    };
  }
  return { online: true };
}

export function matchesPendingCommand(
  pending: PendingCommandRef,
  result: CommandResultMatch | null | undefined,
  action: string
): boolean {
  if (!result) return false;
  if (result.seq <= pending.prevSeq) return false;
  if (result.action !== action) return false;
  return !pending.traceparent || result.traceparent === pending.traceparent;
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
  const cloudSyncing = Boolean(cloudSyncPending);
  const cloudRefreshFlags = useMemo(() => toPendingFlags(cloudRefreshPending), [cloudRefreshPending]);
  const lastRefreshSeen = useRef<string | null | undefined>(undefined);
  const lastSyncSeen = useRef<string | undefined>(undefined);

  const activeCoreAvailability = isCoreOnlineForCloudAction(state, state.activeCoreId);
  const cloudUsage = state.tuyaStatus?.requestUsage;
  const retryBlocked = Boolean(
    cloudUsage?.retryAfterUntil && Number.isFinite(Date.parse(cloudUsage.retryAfterUntil)) &&
    Date.parse(cloudUsage.retryAfterUntil) > Date.now()
  );
  const cloudGuardBlocked = Boolean(cloudUsage?.exhaustedCode || cloudUsage?.budget?.exhausted || retryBlocked);
  const cooldownMs = Math.max(0, (cloudUsage?.refreshCooldownSeconds ?? 5) * 1000);
  const lastRefreshMs = cloudUsage?.lastRefreshAt ? Date.parse(cloudUsage.lastRefreshAt) : NaN;
  const cloudCooldown = Number.isFinite(lastRefreshMs) && Date.now() - lastRefreshMs < cooldownMs;

  useEffect(() => {
    const latest = cloudUsage?.lastRefreshAt ?? null;
    if (lastRefreshSeen.current !== undefined && lastRefreshSeen.current !== latest) {
      setCloudRefreshPending({});
    }
    lastRefreshSeen.current = latest;
  }, [cloudUsage?.lastRefreshAt]);

  useEffect(() => {
    const latest = state.tuyaStatus?.lastSyncIso;
    if (lastSyncSeen.current !== undefined && lastSyncSeen.current !== latest) {
      setCloudSyncPending(null);
    }
    lastSyncSeen.current = latest;
  }, [state.tuyaStatus?.lastSyncIso]);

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

  useEffect(() => {
    if (wsStatus !== 'open') {
      setCloudSyncPending((prev) => (prev === null ? prev : null));
      setCloudRefreshPending((prev) => (Object.keys(prev).length === 0 ? prev : {}));
      return;
    }
    if (cloudSyncPending && !isCoreOnlineForCloudAction(state, cloudSyncPending.coreId).online) {
      setCloudSyncPending(null);
    }
  }, [cloudSyncPending, state, wsStatus]);

  useEffect(() => {
    if (!cloudSyncPending && Object.keys(cloudRefreshPending).length === 0) return;
    const timer = window.setTimeout(() => {
      setCloudSyncPending(null);
      setCloudRefreshPending({});
    }, 20_000);
    return () => window.clearTimeout(timer);
  }, [cloudRefreshPending, cloudSyncPending]);

  const triggerCloudRefresh = (device: Device) => {
    if (!onRefreshCloudDevice || cloudRefreshPending[device.id]) return;
    if (wsStatus !== 'open' || !isCoreOnlineForCloudAction(state, device.coreId).online) return;
    const prevSeq = commandResult?.seq ?? 0;
    const traceparent = onRefreshCloudDevice(device.id) || '';
    setCloudRefreshPending((prev) => ({
      ...prev,
      [device.id]: { traceparent, prevSeq, coreId: device.coreId },
    }));
  };

  const triggerCloudSync = () => {
    if (!onSyncCloud || cloudSyncPending) return;
    if (wsStatus !== 'open' || !activeCoreAvailability.online) return;
    const prevSeq = commandResult?.seq ?? 0;
    const traceparent = onSyncCloud() || '';
    setCloudSyncPending({
      traceparent,
      prevSeq,
      coreId: state.activeCoreId || undefined,
    });
  };

  return {
    cloudSyncing,
    cloudRefreshPending,
    cloudRefreshFlags,
    cloudUsage,
    cloudGuardBlocked,
    cloudCooldown,
    activeCoreAvailability,
    triggerCloudRefresh,
    triggerCloudSync,
  };
}
