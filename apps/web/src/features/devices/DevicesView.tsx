import React, { useEffect, useRef, useState } from 'react';
import {
  Cpu,
  Gauge,
  Lightbulb,
  Plus,
  Power,
  SlidersHorizontal,
  Star,
  Thermometer,
  Trash2,
  Wind,
} from 'lucide-react';
import { AppState, Device, DeviceCategory } from '@ruangkit/contracts';
import { ToggleSwitch } from '../../shared/ui/Primitives.tsx';
import { TUYA_IR_PROFILE_WIFI_SYSTEM } from '@ruangkit/contracts';
import { TuyaIrModal } from './TuyaIrModal.tsx';

interface DevicesViewProps {
  state: AppState;
  selectedRoomId: string | 'all';
  onSelectRoom: (roomId: string | 'all') => void;
  onToggleDevice: (deviceId: string, source?: string) => void;
  onSetDeviceLevel: (deviceId: string, level: number) => void;
  onToggleFavorite: (deviceId: string) => void;
  onDeleteDevice: (deviceId: string) => void;
  onToggleGroup: (groupId: string) => void;
  onRefreshCloudDevice?: (deviceId: string, force?: boolean) => void;
  onSyncCloud?: () => void;
  onOpenProvision: () => void;
  onOpenRoomManager: () => void;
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
  onSelectRoom,
  onToggleDevice,
  onSetDeviceLevel,
  onToggleFavorite,
  onDeleteDevice,
  onToggleGroup,
  onRefreshCloudDevice,
  onSyncCloud,
  onOpenProvision,
  onOpenRoomManager,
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
        <h1 className="text-[22px] font-semibold text-[#142217] dark:text-[#EEF4EF] tracking-[-0.015em]">
          Devices
        </h1>
        <div className="flex items-center gap-2">
          {token && onSyncCloud && (
            <button
              type="button"
              onClick={triggerCloudSync}
              disabled={cloudSyncing || cloudGuardBlocked}
              aria-label="Sync Tuya Cloud"
              title={cloudGuardBlocked ? 'Cloud manual request guard active; retry after the indicated time or reconfigure Core' : 'Explicit manual Tuya Cloud inventory sync (vendor API request). No automatic polling.'}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-full bg-white dark:bg-[#161E1A] text-xs font-semibold text-[#142217] dark:text-[#EEF4EF] rk-pill-shadow disabled:opacity-50"
            >
              {cloudSyncing ? 'Syncing Cloud…' : 'Sync Tuya Cloud'}
            </button>
          )}
          <button
            type="button"
            onClick={onOpenRoomManager}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-full bg-white dark:bg-[#161E1A] text-xs font-semibold text-[#142217] dark:text-[#EEF4EF] rk-pill-shadow"
          >
            <SlidersHorizontal className="w-3.5 h-3.5" /> Rooms
          </button>
          <button
            type="button"
            onClick={onOpenProvision}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-full bg-[#A3E635] hover:bg-[#94D82D] text-[#14260D] text-xs font-semibold"
          >
            <Plus className="w-3.5 h-3.5" /> Add
          </button>
        </div>
      </div>

      {cloudUsage && (
        <div aria-label="Cloud request usage" className="text-[11px] rounded-2xl bg-[#F4F7F4] dark:bg-[#1E2822] px-3 py-2 text-[#435246] dark:text-[#C5D1C8] flex flex-wrap gap-x-4 gap-y-1">
          <span>Local estimate (not official Tuya quota)</span>
          <span>Today requests: {cloudUsage.today?.attempts ?? 0}</span>
          <span>Failures: {cloudUsage.today?.failures ?? 0}</span>
          <span>Blocked: {cloudUsage.today?.blocked ?? 0}</span>
          <span>Last refresh: {cloudUsage.lastRefreshAt || 'never'}</span>
          {cloudUsage.budget && <span>Daily budget: {cloudUsage.budget.used}/{cloudUsage.budget.dailyLimit}</span>}
          {cloudUsage.retryAfterUntil && <span>Retry after: {cloudUsage.retryAfterUntil}</span>}
        </div>
      )}

      {/* Category & Room Filters */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar pb-1">
          {CATEGORIES.map((c) => (
            <button
              key={c.id}
              type="button"
              onClick={() => setCategory(c.id)}
              className={`px-3.5 py-1.5 rounded-full text-xs font-semibold transition-colors whitespace-nowrap ${
                category === c.id
                  ? 'bg-[#559129] dark:bg-[#66AA35] text-white'
                  : 'bg-white dark:bg-[#161E1A] text-[#6C796F] dark:text-[#98A69B] hover:text-[#142217] dark:hover:text-white rk-pill-shadow'
              }`}
            >
              {c.label}
            </button>
          ))}
        </div>

        <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar pb-1">
          <button
            type="button"
            onClick={() => onSelectRoom('all')}
            className={`px-3 py-1.5 rounded-full text-xs font-semibold transition-colors whitespace-nowrap ${
              selectedRoomId === 'all'
                ? 'bg-[#142217] dark:bg-[#A3E635] text-white dark:text-[#14260D]'
                : 'bg-white dark:bg-[#161E1A] text-[#6C796F] dark:text-[#98A69B] rk-pill-shadow'
            }`}
          >
            All Rooms
          </button>
          {state.rooms.map((room) => (
            <button
              key={room.id}
              type="button"
              onClick={() => onSelectRoom(room.id)}
              className={`px-3 py-1.5 rounded-full text-xs font-semibold transition-colors whitespace-nowrap ${
                selectedRoomId === room.id
                  ? 'bg-[#142217] dark:bg-[#A3E635] text-white dark:text-[#14260D]'
                  : 'bg-white dark:bg-[#161E1A] text-[#6C796F] dark:text-[#98A69B] rk-pill-shadow'
              }`}
            >
              {room.name}
            </button>
          ))}
        </div>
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
                  <div className="text-sm font-semibold text-[#142217] dark:text-[#EEF4EF] truncate">
                    {group.name}
                  </div>
                  <div className="text-xs text-[#6C796F] dark:text-[#98A69B]">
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
        <div className="rk-card p-10 text-center text-xs text-[#6C796F] dark:text-[#98A69B]">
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
                          ? 'bg-[#559129] dark:bg-[#66AA35] text-white'
                          : 'bg-[#EFF4F0] dark:bg-[#232F28] text-[#6C796F] dark:text-[#98A69B]'
                      }`}
                    >
                      <Icon className="w-4 h-4" />
                    </div>
                    <div className="min-w-0">
                      <div className="text-sm font-semibold text-[#142217] dark:text-[#EEF4EF] truncate">
                        {device.name}
                      </div>
                      <div className="text-[11px] text-[#6C796F] dark:text-[#98A69B] truncate">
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

                <div className="rounded-2xl bg-[#F4F7F4] dark:bg-[#1E2822] px-3.5 py-2.5 text-xs text-[#435246] dark:text-[#C5D1C8] font-mono truncate">
                  {formatMetrics(device)}
                </div>

                {isTuya && device.tuyaMode === 'cloud' && (
                  <div className="flex flex-wrap items-center gap-2 text-[10px] text-[#6C796F] dark:text-[#98A69B]">
                    <span>Observed {device.lastSeen || 'never'}</span>
                    {cloudStale && <span className="px-1.5 py-0.5 rounded-full bg-[#FFF4E5] text-[#8E5400]">Stale cache</span>}
                    {device.tuyaCommand && (
                      <span className="px-1.5 py-0.5 rounded-full bg-[#EFF4F0] dark:bg-[#232F28]">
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
                    className="self-start px-2.5 py-1 rounded-full bg-[#EFF4F0] dark:bg-[#232F28] text-[10px] font-semibold text-[#435246] dark:text-[#C5D1C8] disabled:opacity-50"
                  >
                    {refreshPending ? 'Refreshing…' : 'Refresh Cloud'}
                  </button>
                )}

                {isControllable && typeof device.level === 'number' && (
                  <label className="flex items-center gap-2 text-[11px] text-[#6C796F] dark:text-[#98A69B]">
                    <span className="shrink-0">Level</span>
                    <input
                      type="range"
                      min={0}
                      max={100}
                      value={Math.max(0, Math.min(100, device.level))}
                      aria-label={`${device.name} level`}
                      onChange={(event) => onSetDeviceLevel(device.id, Number(event.target.value))}
                      className="min-w-0 flex-1 accent-[#559129]"
                    />
                    <span className="w-8 text-right tabular-nums">{device.level}%</span>
                  </label>
                )}

                <div className="flex items-center justify-between text-[11px] text-[#6C796F] dark:text-[#98A69B] gap-2">
                  <span className="min-w-0 flex-1 truncate font-mono">
                    {device.mqttTopic || device.tuyaLocalIp || device.tuyaDeviceId || 'local'}
                  </span>
                  <div className="flex items-center gap-1 shrink-0">
                    {isTuya && (
                      <span
                        className="px-2 py-0.5 rounded-full bg-[#E5F4DE] dark:bg-[#1E3317] text-[#457A20] dark:text-[#A3E635] text-[10px] font-semibold"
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
                              ? 'bg-[#EFF4F0] dark:bg-[#232F28] text-[#435246] dark:text-[#C5D1C8]'
                              : 'bg-[#F4F4F4] dark:bg-[#202722] text-[#9AA79D] cursor-not-allowed'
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
                        device.isFavorite ? 'text-[#EAB308]' : 'text-[#9AA79D] dark:text-[#66756A]'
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
                      className="w-7 h-7 rounded-full text-[#9AA79D] dark:text-[#66756A] hover:text-[#D9482B] flex items-center justify-center"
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
      )}
    </div>
  );
};
