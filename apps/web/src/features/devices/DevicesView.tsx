import React, { lazy, Suspense, useEffect, useRef, useState } from 'react';
import {
  Cpu,
  Gauge,
  Lightbulb,
  Plus,
  Power,
  Star,
  Thermometer,
  Trash2,
  Wind,
} from 'lucide-react';
import { AppState, Device, DeviceCategory } from '@ruangkit/contracts';
import { ToggleSwitch } from '../../shared/ui/Primitives.tsx';
import { TUYA_IR_PROFILE_WIFI_SYSTEM } from '@ruangkit/contracts';
import { ModalSkeleton } from '../../shared/ui/Skeleton.tsx';

const TuyaIrModal = lazy(() =>
  import('./TuyaIrModal.tsx').then((module) => ({ default: module.TuyaIrModal }))
);

interface DevicesViewProps {
  state: AppState;
  selectedRoomId: string | 'all';
  onToggleDevice: (deviceId: string, source?: string) => void;
  onSetDeviceLevel: (deviceId: string, level: number) => void;
  onToggleFavorite: (deviceId: string) => void;
  onDeleteDevice: (deviceId: string) => void;
  onToggleGroup: (groupId: string) => void;
  onRefreshCloudDevice?: (deviceId: string, force?: boolean) => void;
  onSyncCloud?: () => void;
  onOpenProvision: () => void;
  token?: string | null;
}

const CATEGORIES: Array<{ id: 'all' | DeviceCategory; label: string }> = [
  { id: 'all', label: 'All' },
  { id: 'lighting', label: 'Lighting' },
  { id: 'blinds', label: 'Blinds' },
  { id: 'climate', label: 'Climate' },
  { id: 'switches', label: 'Switches' },
  { id: 'meters', label: 'Meters' },
  { id: 'sensors', label: 'Sensors' },
];

function getIcon(cat: DeviceCategory) {
  switch (cat) {
    case 'meters':
      return Gauge;
    case 'sensors':
      return Wind;
    case 'lighting':
      return Lightbulb;
    case 'climate':
      return Thermometer;
    case 'switches':
      return Cpu;
    default:
      return Power;
  }
}

function formatMetrics(device: Device): string {
  const m = device.metrics;
  if (!m) return device.isOn ? 'On' : 'Off';
  const keys = Object.entries(m)
    .filter(([, v]) => v !== undefined)
    .slice(0, 3)
    .map(([k, v]) => `${k}: ${String(v)}`);
  return keys.join(' · ') || (device.isOn ? 'On' : 'Off');
}

export const DevicesView: React.FC<DevicesViewProps> = ({
  state,
  selectedRoomId,
  onToggleDevice,
  onSetDeviceLevel,
  onToggleFavorite,
  onDeleteDevice,
  onToggleGroup,
  onRefreshCloudDevice,
  onSyncCloud,
  onOpenProvision,
  token = null,
}) => {
  const [category, setCategory] = useState<'all' | DeviceCategory>('all');
  const [irDeviceId, setIrDeviceId] = useState<string | null>(null);
  const [cloudRefreshPending, setCloudRefreshPending] = useState<Record<string, boolean>>({});
  const [cloudSyncing, setCloudSyncing] = useState(false);
  const lastRefreshSeen = useRef<string | null | undefined>(undefined);
  const lastSyncSeen = useRef<string | undefined>(undefined);
  const irDevice = irDeviceId ? state.devices.find((device) => device.id === irDeviceId) ?? null : null;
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
      setCloudSyncing(false);
    }
    lastSyncSeen.current = latest;
  }, [state.tuyaStatus?.lastSyncIso]);

  useEffect(() => {
    if (!cloudSyncing && Object.keys(cloudRefreshPending).length === 0) return;
    const timer = window.setTimeout(() => {
      setCloudSyncing(false);
      setCloudRefreshPending({});
    }, 20_000);
    return () => window.clearTimeout(timer);
  }, [cloudRefreshPending, cloudSyncing]);

  const triggerCloudRefresh = (device: Device) => {
    if (!onRefreshCloudDevice || cloudRefreshPending[device.id]) return;
    setCloudRefreshPending((prev) => ({ ...prev, [device.id]: true }));
    onRefreshCloudDevice(device.id);
  };

  const triggerCloudSync = () => {
    if (!onSyncCloud || cloudSyncing) return;
    setCloudSyncing(true);
    onSyncCloud();
  };

  const filtered = state.devices.filter((d) => {
    if (selectedRoomId !== 'all' && d.roomId !== selectedRoomId) return false;
    if (category !== 'all' && d.category !== category) return false;
    return true;
  });

  return (
    <div className="space-y-5 pb-24 md:pb-6 rk-animate-in">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-[22px] font-semibold text-ink tracking-[-0.015em]">
          Devices
        </h1>
        <div className="flex flex-wrap items-center gap-2">
          {token && onSyncCloud && (
            <button
              type="button"
              onClick={triggerCloudSync}
              disabled={cloudSyncing || cloudGuardBlocked}
              aria-label="Sync Tuya Cloud"
              title={cloudGuardBlocked ? 'Cloud manual request guard active; retry after the indicated time or reconfigure Core' : 'Explicit manual Tuya Cloud inventory sync (vendor API request). No automatic polling.'}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-full bg-surface text-xs font-semibold text-ink border border-border rk-pill-shadow disabled:opacity-50"
            >
              {cloudSyncing ? 'Syncing Cloud…' : 'Sync Tuya Cloud'}
            </button>
          )}
          <button
            type="button"
            onClick={onOpenProvision}
            aria-label="Add Device"
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-full bg-primary hover:bg-primary-hover text-on-primary text-xs font-semibold shadow-primary transition-colors"
          >
            <Plus className="w-3.5 h-3.5" />
            Add Device
          </button>
        </div>
      </div>

      {cloudUsage && (
        <div aria-label="Cloud request usage" className="text-[11px] rounded-2xl bg-surface-subtle px-3 py-2 text-ink-muted flex flex-wrap gap-x-4 gap-y-1">
          <span>Local estimate (not official Tuya quota)</span>
          <span>Today requests: {cloudUsage.today?.attempts ?? 0}</span>
          <span>Failures: {cloudUsage.today?.failures ?? 0}</span>
          <span>Blocked: {cloudUsage.today?.blocked ?? 0}</span>
          <span>Last refresh: {cloudUsage.lastRefreshAt || 'never'}</span>
          {cloudUsage.budget && <span>Daily budget: {cloudUsage.budget.used}/{cloudUsage.budget.dailyLimit}</span>}
          {cloudUsage.retryAfterUntil && <span>Retry after: {cloudUsage.retryAfterUntil}</span>}
        </div>
      )}

      {/* Category Filters */}
      <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar pb-1">
        {CATEGORIES.map((c) => (
          <button
            key={c.id}
            type="button"
            onClick={() => setCategory(c.id)}
            className={`px-3.5 py-1.5 rounded-full text-xs font-semibold transition-colors whitespace-nowrap ${
              category === c.id
                ? 'border border-selected-border bg-selected text-ink'
                : 'border border-border bg-surface text-ink-muted hover:bg-surface-subtle hover:text-ink rk-pill-shadow'
            }`}
          >
            {c.label}
          </button>
        ))}
      </div>

      {/* Device Groups if any */}
      {state.deviceGroups.length > 0 && (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3.5">
          {state.deviceGroups.map((group) => {
            const anyOn = state.devices
              .filter((d) => group.deviceIds.includes(d.id))
              .some((d) => d.isOn);
            return (
              <div key={group.id} className="rk-card p-4 flex items-center justify-between gap-3">
                <div className="min-w-0">
                  <div className="text-sm font-semibold text-ink truncate">
                    {group.name}
                  </div>
                  <div className="text-xs text-ink-muted">
                    {group.deviceIds.length} nodes
                  </div>
                </div>
                <ToggleSwitch
                  checked={anyOn}
                  onChange={() => onToggleGroup(group.id)}
                  ariaLabel={`Toggle ${group.name}`}
                  size="sm"
                />
              </div>
            );
          })}
        </div>
      )}

      {/* Devices Grid */}
      {filtered.length === 0 ? (
        <div className="rk-card p-10 text-center text-xs text-ink-muted">
          No live devices yet.
        </div>
      ) : (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
          {filtered.map((device) => {
            const Icon = getIcon(device.category);
            const roomName = state.rooms.find((r) => r.id === device.roomId)?.name ?? 'Unassigned';
            const isControllable =
              device.category === 'switches' ||
              device.category === 'lighting' ||
              Boolean(device.commandTopic) ||
              Boolean(device.tuyaDeviceId);
            const isTuya = Boolean(device.tuyaDeviceId);
            const cloudCanRefresh = Boolean(
              isTuya &&
              device.tuyaMode === 'cloud' &&
              typeof device.tuyaCanonicalDeviceId === 'string' &&
              /^d_[A-Za-z0-9_-]+$/.test(device.tuyaCanonicalDeviceId) &&
              (!device.tuyaCanonicalCoreId || device.tuyaCanonicalCoreId === (device.coreId || state.activeCoreId))
            );
            const observedMs = device.lastSeen ? Date.parse(device.lastSeen) : NaN;
            const cloudStale = isTuya && device.tuyaMode === 'cloud' &&
              Number.isFinite(observedMs) && Date.now() - observedMs > 5 * 60 * 1000;
            const refreshPending = Boolean(cloudRefreshPending[device.id]);
            return (
              <div key={device.id} className="rk-card rk-card-hover p-5 flex flex-col justify-between gap-4">
                <div className="flex items-start justify-between gap-2">
                  <div className="flex items-center gap-3 min-w-0">
                    <div
                      className={`w-10 h-10 rounded-full flex items-center justify-center shrink-0 ${
                        device.isOn
                          ? 'bg-success-bg text-success'
                          : 'bg-secondary text-ink-muted'
                      }`}
                    >
                      <Icon className="w-4 h-4" />
                    </div>
                    <div className="min-w-0">
                      <div className="text-sm font-semibold text-ink truncate">
                        {device.name}
                      </div>
                      <div className="text-[11px] text-ink-muted truncate">
                        {roomName} · {device.protocol.replace('_', ' ').toUpperCase()}
                      </div>
                    </div>
                  </div>
                  {isControllable && (
                    <ToggleSwitch
                      checked={device.isOn}
                      onChange={() => onToggleDevice(device.id, 'Devices')}
                      ariaLabel={`Toggle ${device.name}`}
                      size="sm"
                    />
                  )}
                </div>

                <div className="rounded-2xl bg-surface-subtle px-3.5 py-2.5 text-xs text-ink-muted font-mono truncate">
                  {formatMetrics(device)}
                </div>

                {isTuya && device.tuyaMode === 'cloud' && (
                  <div className="flex flex-wrap items-center gap-2 text-[10px] text-ink-muted">
                    <span>Observed {device.lastSeen || 'never'}</span>
                    {cloudStale && <span className="px-1.5 py-0.5 rounded-full bg-warning-bg text-warning">Stale cache</span>}
                    {device.tuyaCommand && (
                      <span className="px-1.5 py-0.5 rounded-full bg-secondary">
                        Command {device.tuyaCommand.status}{device.tuyaCommand.pending ? ' (pending)' : ''} → {String(device.tuyaCommand.desiredValue)}
                      </span>
                    )}
                  </div>
                )}

                {cloudCanRefresh && onRefreshCloudDevice && (
                  <button
                    type="button"
                    disabled={!token || refreshPending || cloudGuardBlocked || cloudCooldown}
                    onClick={() => triggerCloudRefresh(device)}
                    aria-label={`Refresh Cloud ${device.name}`}
                    title={cloudGuardBlocked || cloudCooldown
                      ? 'Manual Cloud refresh cooldown/budget/rate guard active'
                      : 'Explicit manual Tuya Cloud status refresh (one vendor API action; no polling)'}
                    className="self-start px-2.5 py-1 rounded-full bg-secondary text-[10px] font-semibold text-ink-muted disabled:opacity-50"
                  >
                    {refreshPending ? 'Refreshing…' : 'Refresh Cloud'}
                  </button>
                )}

                {isControllable && typeof device.level === 'number' && (
                  <label className="flex items-center gap-2 text-[11px] text-ink-muted">
                    <span className="shrink-0">Level</span>
                    <input
                      type="range"
                      min={0}
                      max={100}
                      value={Math.max(0, Math.min(100, device.level))}
                      aria-label={`${device.name} level`}
                      onChange={(event) => onSetDeviceLevel(device.id, Number(event.target.value))}
                      className="min-w-0 flex-1 accent-accent"
                    />
                    <span className="w-8 text-right tabular-nums">{device.level}%</span>
                  </label>
                )}

                <div className="flex items-center justify-between text-[11px] text-ink-muted gap-2">
                  <span className="min-w-0 flex-1 truncate font-mono">
                    {device.mqttTopic || device.tuyaLocalIp || device.tuyaDeviceId || 'local'}
                  </span>
                  <div className="flex items-center gap-1 shrink-0">
                    {isTuya && (
                      <span
                        className="px-2 py-0.5 rounded-full bg-success-bg text-success text-[10px] font-semibold"
                        title="Tuya Local and Tuya Cloud are independent integrations with independent IDs and credentials"
                      >
                        {device.tuyaMode === 'local' ? 'Local' : 'Cloud'}
                      </span>
                    )}
                    {isTuya && device.tuyaMode === 'local' && (() => {
                      const canonical = device.tuyaCanonicalDeviceId;
                      const hasCanonical = typeof canonical === 'string' && /^d_[A-Za-z0-9_-]+$/.test(canonical);
                      const irCapable = Boolean(
                        hasCanonical &&
                        device.tuyaIrProfile === TUYA_IR_PROFILE_WIFI_SYSTEM &&
                        device.tuyaCanonicalCoreId &&
                        device.tuyaCanonicalCoreId === (device.coreId || state.activeCoreId)
                      );
                      const unavailableReason = !hasCanonical
                        ? 'Local IR unavailable: waiting for Core canonical device synchronization'
                        : device.tuyaIrProfile !== TUYA_IR_PROFILE_WIFI_SYSTEM
                          ? 'Local IR unavailable: device has no explicit verified Local IR profile'
                          : 'Local IR unavailable: canonical Core owner mismatch';
                      return (
                        <button
                          type="button"
                          disabled={!irCapable}
                          onClick={() => {
                            if (irCapable) setIrDeviceId(device.id);
                          }}
                          aria-label={irCapable ? `Manage Local IR for ${device.name}` : `Local IR unavailable for ${device.name}`}
                          className={`px-2 py-0.5 rounded-full text-[10px] font-semibold ${
                            irCapable
                              ? 'bg-secondary text-ink-muted'
                              : 'bg-disabled text-disabled-ink cursor-not-allowed'
                          }`}
                          title={irCapable ? 'Local IR learning and saved codes (independent from Tuya Cloud)' : unavailableReason}
                        >
                          Local IR
                        </button>
                      );
                    })()}
                    <button
                      type="button"
                      onClick={() => onToggleFavorite(device.id)}
                      aria-label={`Star ${device.name}`}
                      className={`w-7 h-7 rounded-full flex items-center justify-center ${
                        device.isFavorite ? 'text-warning' : 'text-ink-subtle'
                      }`}
                    >
                      <Star className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        if (window.confirm(`Remove ${device.name}? This action cannot be undone.`)) {
                          onDeleteDevice(device.id);
                        }
                      }}
                      aria-label={`Remove ${device.name}`}
                      className="w-7 h-7 rounded-full text-ink-subtle hover:text-error flex items-center justify-center"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}
      {irDevice && (
        <Suspense fallback={<ModalSkeleton label="Loading Local IR" />}>
          <TuyaIrModal
            token={token}
            coreId={irDevice.coreId || state.activeCoreId}
            device={{
              id: irDevice.tuyaCanonicalDeviceId || '',
              name: irDevice.name,
              coreId: irDevice.tuyaCanonicalCoreId,
              tuyaMode: irDevice.tuyaMode,
              irProfile: irDevice.tuyaIrProfile,
              online: irDevice.online,
            }}
            onClose={() => setIrDeviceId(null)}
          />
        </Suspense>
      )}
    </div>
  );
};
