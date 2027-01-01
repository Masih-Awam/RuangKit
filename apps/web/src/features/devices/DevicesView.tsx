import React, { lazy, Suspense, useEffect, useMemo, useRef, useState } from 'react';
import {
  Cpu,
  Gauge,
  LayoutGrid,
  Lightbulb,
  List,
  Plus,
  Power,
  Search,
  Star,
  Thermometer,
  Trash2,
  Wind,
} from 'lucide-react';
import { AppState, Device, DeviceCategory, deviceSupportsPower, deviceSupportsLevel } from '@ruangkit/contracts';
import { ToggleSwitch } from '../../shared/ui/Primitives.tsx';
import { TUYA_IR_PROFILE_WIFI_SYSTEM } from '@ruangkit/contracts';
import { LazyChunkError, ModalSkeleton } from '../../shared/ui/Skeleton.tsx';
import { ErrorBoundary } from '../../app/ErrorBoundary.tsx';
import { Pagination, usePagination } from '../../shared/ui/Pagination.tsx';
import { DeviceListView } from './DeviceListView.tsx';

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
  onEditDevice?: (deviceId: string, name?: string, roomId?: string) => string | undefined;
  onToggleGroup: (groupId: string) => void;
  onRefreshCloudDevice?: (deviceId: string, force?: boolean) => void;
  onSyncCloud?: () => void;
  onOpenProvision: () => void;
  commandResult?: {
    seq: number;
    action: string;
    traceparent: string;
    ok: boolean;
    problem?: { detail?: string; title?: string };
  } | null;
  token?: string | null;
}

const DEVICE_PAGE_SIZES = [12, 24, 50] as const;

type AdapterFilter = 'all' | 'tuya-local' | 'tuya-cloud' | 'zigbee' | 'mqtt';

function matchesAdapter(device: Device, adapter: AdapterFilter): boolean {
  if (adapter === 'all') return true;
  if (adapter === 'tuya-local') return device.protocol === 'tuya_local' || (Boolean(device.tuyaDeviceId) && device.tuyaMode !== 'cloud');
  if (adapter === 'tuya-cloud') return device.protocol === 'tuya_cloud' || (Boolean(device.tuyaDeviceId) && device.tuyaMode === 'cloud');
  if (adapter === 'zigbee') return device.protocol === 'zigbee2mqtt';
  return device.protocol === adapter;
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
  const keys = Object.entries(m ?? {})
    .filter(([, v]) => v !== undefined)
    .slice(0, 3)
    .map(([k, v]) => `${k}: ${String(v)}`);
  if (typeof device.wattage === 'number' && m?.watt === undefined) keys.push(`watt: ${device.wattage}`);
  if (keys.length > 0) return keys.join(' · ');
  if (!device.lastSeen) return device.online ? 'Awaiting telemetry' : 'Offline · awaiting telemetry';
  return device.online ? (device.isOn ? 'On' : 'Off') : 'Offline';
}

export const DevicesView: React.FC<DevicesViewProps> = ({
  state,
  selectedRoomId,
  onToggleDevice,
  onSetDeviceLevel,
  onToggleFavorite,
  onDeleteDevice,
  onEditDevice,
  onToggleGroup,
  onRefreshCloudDevice,
  onSyncCloud,
  onOpenProvision,
  commandResult = null,
  token = null,
}) => {
  const [category, setCategory] = useState<'all' | DeviceCategory>('all');
  const [adapterFilter, setAdapterFilter] = useState<AdapterFilter>('all');
  const [statusFilter, setStatusFilter] = useState<'all' | 'online' | 'offline'>('all');
  const [coreFilter, setCoreFilter] = useState<'all' | string>('all');
  const [viewMode, setViewMode] = useState<'grid' | 'list'>('grid');
  const [query, setQuery] = useState('');
  const [irDeviceId, setIrDeviceId] = useState<string | null>(null);
  const [editingDeviceId, setEditingDeviceId] = useState<string | null>(null);
  const [editName, setEditName] = useState('');
  const [editRoomId, setEditRoomId] = useState('');
  const [editError, setEditError] = useState('');
  const [editPending, setEditPending] = useState<{ traceparent: string; prevSeq: number } | null>(null);
  const [levelDrafts, setLevelDrafts] = useState<Record<string, number>>({});
  const [cloudRefreshPending, setCloudRefreshPending] = useState<Record<string, boolean>>({});
  const [cloudSyncing, setCloudSyncing] = useState(false);
  const lastRefreshSeen = useRef<string | null | undefined>(undefined);
  const lastSyncSeen = useRef<string | undefined>(undefined);
  const irDevice = irDeviceId ? state.devices.find((device) => device.id === irDeviceId) ?? null : null;
  const editingDevice = editingDeviceId ? state.devices.find((device) => device.id === editingDeviceId) ?? null : null;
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

  // Close the edit dialog only on a matching traceparent-acknowledged save.
  useEffect(() => {
    if (!editPending || !commandResult) return;
    if (commandResult.seq <= editPending.prevSeq) return;
    if (commandResult.action !== 'device:update' || commandResult.traceparent !== editPending.traceparent) return;
    setEditPending(null);
    if (commandResult.ok) {
      setEditingDeviceId(null);
      setEditError('');
    } else {
      setEditError(commandResult.problem?.detail || commandResult.problem?.title || 'Server rejected the edit. Your draft was kept.');
    }
  }, [commandResult, editPending]);

  useEffect(() => {
    if (!editPending) return;
    const timer = window.setTimeout(() => {
      setEditPending(null);
      setEditError('Save unconfirmed (timeout). Your draft was kept; retry when ready.');
    }, 8_000);
    return () => window.clearTimeout(timer);
  }, [editPending]);

  const commitLevel = (device: Device) => {
    const draft = levelDrafts[device.id];
    setLevelDrafts((prev) => {
      const next = { ...prev };
      delete next[device.id];
      return next;
    });
    if (typeof draft === 'number' && draft !== device.level) {
      onSetDeviceLevel(device.id, draft);
    }
  };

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

  const deviceById = useMemo(
    () => new Map(state.devices.map((device) => [device.id, device])),
    [state.devices]
  );
  const roomNameById = useMemo(
    () => new Map(state.rooms.map((room) => [room.id, room.name])),
    [state.rooms]
  );
  const normalizedQuery = query.trim().toLowerCase();
  const filtered = useMemo(
    () =>
      state.devices.filter((d) => {
        if (selectedRoomId !== 'all' && d.roomId !== selectedRoomId) return false;
        if (category !== 'all' && d.category !== category) return false;
        if (!matchesAdapter(d, adapterFilter)) return false;
        if (statusFilter === 'online' && !d.online) return false;
        if (statusFilter === 'offline' && d.online) return false;
        if (coreFilter !== 'all' && d.coreId !== coreFilter) return false;
        if (!normalizedQuery) return true;
        const roomName = roomNameById.get(d.roomId) ?? 'Unassigned';
        return [
          d.name,
          d.category,
          d.protocol.replace('_', ' '),
          roomName,
          d.mqttTopic ?? '',
          d.tuyaDeviceId ?? '',
        ].some((value) => value.toLowerCase().includes(normalizedQuery));
      }),
    [adapterFilter, category, coreFilter, normalizedQuery, roomNameById, selectedRoomId, state.devices, statusFilter]
  );
  const pagination = usePagination({
    totalItems: filtered.length,
    initialPageSize: 12,
    pageSizeOptions: DEVICE_PAGE_SIZES,
  });
  const visibleDevices = pagination.slicePage(filtered);

  useEffect(() => {
    pagination.resetPage();
  }, [selectedRoomId, pagination.resetPage]);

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

      {/* Search + Filters + View Mode (applied before pagination) */}
      <div className="space-y-2">
        <div className="flex flex-wrap items-center gap-2">
          <div className="relative flex-1 min-w-[180px] sm:max-w-xs">
            <Search className="w-4 h-4 text-ink-muted absolute left-3.5 top-1/2 -translate-y-1/2" />
            <input
              type="search"
              value={query}
              onChange={(event) => {
                setQuery(event.target.value);
                pagination.resetPage();
              }}
              placeholder="Search devices..."
              aria-label="Search devices"
              className="w-full pl-10 pr-4 py-2 rounded-full bg-surface text-xs text-ink placeholder:text-ink-subtle rk-pill-shadow"
            />
          </div>

          <select
            aria-label="Filter by adapter"
            value={adapterFilter}
            onChange={(e) => {
              setAdapterFilter(e.target.value as AdapterFilter);
              pagination.resetPage();
            }}
            className="px-3 py-2 rounded-full bg-surface border border-border text-xs text-ink rk-pill-shadow"
          >
            <option value="all">All adapters</option>
            <option value="tuya-local">Tuya Local</option>
            <option value="tuya-cloud">Tuya Cloud</option>
            <option value="zigbee">Zigbee</option>
            <option value="mqtt">MQTT</option>
          </select>

          <select
            aria-label="Filter by status"
            value={statusFilter}
            onChange={(e) => {
              setStatusFilter(e.target.value as 'all' | 'online' | 'offline');
              pagination.resetPage();
            }}
            className="px-3 py-2 rounded-full bg-surface border border-border text-xs text-ink rk-pill-shadow"
          >
            <option value="all">All statuses</option>
            <option value="online">Online</option>
            <option value="offline">Offline</option>
          </select>

          {state.cores.length > 0 && (
            <select
              aria-label="Filter by Core node"
              value={coreFilter}
              onChange={(e) => {
                setCoreFilter(e.target.value);
                pagination.resetPage();
              }}
              className="px-3 py-2 rounded-full bg-surface border border-border text-xs text-ink rk-pill-shadow"
            >
              <option value="all">All Cores</option>
              {state.cores.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>
          )}

          <div className="inline-flex rounded-full bg-surface border border-border p-0.5 rk-pill-shadow ml-auto">
            <button
              type="button"
              aria-label="Grid view"
              aria-pressed={viewMode === 'grid'}
              onClick={() => setViewMode('grid')}
              className={`p-1.5 rounded-full transition-colors ${
                viewMode === 'grid' ? 'bg-selected text-accent' : 'text-ink-muted hover:text-ink'
              }`}
            >
              <LayoutGrid className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              aria-label="List view"
              aria-pressed={viewMode === 'list'}
              onClick={() => {
                setViewMode('list');
                if (pagination.pageSize === 12) pagination.setPageSize(50);
              }}
              className={`p-1.5 rounded-full transition-colors ${
                viewMode === 'list' ? 'bg-selected text-accent' : 'text-ink-muted hover:text-ink'
              }`}
            >
              <List className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>

        <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar pb-1">
          {CATEGORIES.map((c) => (
            <button
              key={c.id}
              type="button"
              onClick={() => {
                setCategory(c.id);
                pagination.resetPage();
              }}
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
      </div>

      {/* Device Groups if any */}
      {state.deviceGroups.length > 0 && (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3.5">
          {state.deviceGroups.map((group) => {
            const anyOn = group.deviceIds.some((deviceId) => deviceById.get(deviceId)?.isOn);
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

      {/* Devices Grid or Compact List */}
      {filtered.length === 0 ? (
        <div className="rk-card p-10 text-center text-xs text-ink-muted">
          No live devices yet.
        </div>
      ) : viewMode === 'list' ? (
        <DeviceListView
          devices={visibleDevices}
          roomNameById={roomNameById}
          getIcon={getIcon}
          formatMetrics={formatMetrics}
          onToggleDevice={onToggleDevice}
          onDeleteDevice={onDeleteDevice}
        />
      ) : (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
          {visibleDevices.map((device) => {
            const Icon = getIcon(device.category);
            const roomName = roomNameById.get(device.roomId) ?? 'Unassigned';
            const isControllable = deviceSupportsPower(device);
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

                {deviceSupportsLevel(device) && (
                  <label className="flex items-center gap-2 text-[11px] text-ink-muted">
                    <span className="shrink-0">Level</span>
                    <input
                      type="range"
                      min={0}
                      max={100}
                      value={Math.max(0, Math.min(100, levelDrafts[device.id] ?? device.level ?? 0))}
                      aria-label={`${device.name} level`}
                      onChange={(event) => setLevelDrafts((prev) => ({ ...prev, [device.id]: Number(event.target.value) }))}
                      onPointerUp={() => commitLevel(device)}
                      onKeyUp={() => commitLevel(device)}
                      onBlur={() => commitLevel(device)}
                      className="min-w-0 flex-1 accent-accent"
                    />
                    <span className="w-8 text-right tabular-nums">{Math.round(levelDrafts[device.id] ?? device.level ?? 0)}%</span>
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
                    {onEditDevice && (
                      <button
                        type="button"
                        onClick={() => {
                          setEditingDeviceId(device.id);
                          setEditName(device.name);
                          setEditRoomId(device.roomId);
                          setEditError('');
                        }}
                        aria-label={`Edit ${device.name}`}
                        className="w-7 h-7 rounded-full text-ink-subtle hover:text-ink flex items-center justify-center"
                      >
                        Edit
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => {
                        if (window.confirm(`Unlink ${device.name} from this workspace? This disables any active Tuya Local session but does not unpair or reset the physical device. You can restore the binding explicitly via Add Device > Removed devices.`)) {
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
      {editingDevice && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
          <div role="dialog" aria-modal="true" aria-label="Edit device" className="rk-card w-full max-w-md p-5 space-y-4">
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-sm font-semibold text-ink">Edit {editingDevice.name}</h2>
              <button
                type="button"
                aria-label="Close edit dialog"
                disabled={Boolean(editPending)}
                onClick={() => {
                  setEditingDeviceId(null);
                  setEditPending(null);
                  setEditError('');
                }}
                className="text-xs text-ink-muted hover:text-ink disabled:opacity-50"
              >
                Close
              </button>
            </div>
            <label className="block text-xs text-ink-muted">
              Name
              <input
                aria-label="Device name"
                value={editName}
                disabled={Boolean(editPending)}
                onChange={(event) => setEditName(event.target.value)}
                className="mt-1 w-full rounded-md border border-border bg-surface px-2 py-1 text-sm text-ink"
              />
            </label>
            <label className="block text-xs text-ink-muted">
              Room
              <select
                aria-label="Device room"
                value={editRoomId}
                disabled={Boolean(editPending)}
                onChange={(event) => setEditRoomId(event.target.value)}
                className="mt-1 w-full rounded-md border border-border bg-surface px-2 py-1 text-sm text-ink"
              >
                {state.rooms.map((room) => (
                  <option key={room.id} value={room.id}>{room.name}</option>
                ))}
              </select>
            </label>
            {editError && <p role="alert" className="text-xs text-error">{editError}</p>}
            <div className="flex justify-end gap-2">
              <button
                type="button"
                disabled={Boolean(editPending)}
                onClick={() => {
                  setEditingDeviceId(null);
                  setEditPending(null);
                  setEditError('');
                }}
                className="px-3 py-1.5 rounded-full bg-surface border border-border text-xs font-semibold text-ink disabled:opacity-50"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={Boolean(editPending)}
                onClick={() => {
                  if (editName.trim().length < 2) {
                    setEditError('Device name min 2 characters.');
                    return;
                  }
                  const traceparent = onEditDevice?.(editingDevice.id, editName.trim(), editRoomId);
                  if (!traceparent) {
                    setEditError('Unable to submit edit (connection unavailable). Your draft was kept.');
                    return;
                  }
                  setEditError('');
                  setEditPending({ traceparent, prevSeq: commandResult?.seq ?? 0 });
                }}
                className="px-3 py-1.5 rounded-full bg-primary text-on-primary text-xs font-semibold disabled:opacity-50"
              >
                {editPending ? 'Saving…' : 'Save'}
              </button>
            </div>
          </div>
        </div>
      )}
      <Pagination
        page={pagination.page}
        pageCount={pagination.pageCount}
        pageSize={pagination.pageSize}
        totalItems={filtered.length}
        pageSizeOptions={DEVICE_PAGE_SIZES}
        onPageChange={pagination.setPage}
        onPageSizeChange={pagination.setPageSize}
      />
      {irDevice && (
        <ErrorBoundary
          fallback={
            <LazyChunkError
              label="Local IR failed to load"
              onClose={() => setIrDeviceId(null)}
            />
          }
        >
          <Suspense
            fallback={
              <ModalSkeleton label="Loading Local IR" onClose={() => setIrDeviceId(null)} />
            }
          >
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
        </ErrorBoundary>
      )}
    </div>
  );
};
