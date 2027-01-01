import React, { lazy, Suspense, useEffect, useMemo, useRef, useState } from 'react';
import {
  Cpu,
  Gauge,
  LayoutGrid,
  Lightbulb,
  List,
  MoreHorizontal,
  Plus,
  Power,
  Radio,
  Search,
  Star,
  Thermometer,
  Trash2,
  Wind,
} from 'lucide-react';
import { Select } from '../../shared/ui/Select';
import { AppState, Device, DeviceCategory, deviceSupportsPower, deviceSupportsLevel } from '@ruangkit/contracts';
import { ToggleSwitch } from '../../shared/ui/Primitives.tsx';
import { LazyChunkError, ModalSkeleton } from '../../shared/ui/Skeleton.tsx';
import { ErrorBoundary } from '../../app/ErrorBoundary.tsx';
import { Pagination, usePagination } from '../../shared/ui/Pagination.tsx';
import { DeviceListView } from './DeviceListView.tsx';
import { DeviceEditModal } from './DeviceEditModal.tsx';
import {
  formatAdapterBadge,
  formatDeviceSummary,
  formatRawTelemetry,
  getDeviceConnectivity,
  getDeviceTelemetryChips,
  getLocalIrAvailability,
  isIrRemoteDevice,
  matchesConnectivityFilter,
  type DeviceStatusFilter,
} from './deviceCardHelpers.ts';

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

function getIcon(cat: DeviceCategory, device?: Device) {
  if (device && isIrRemoteDevice(device)) return Radio;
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
  const [statusFilter, setStatusFilter] = useState<DeviceStatusFilter>('all');
  const [coreFilter, setCoreFilter] = useState<'all' | string>('all');
  const [viewMode, setViewMode] = useState<'grid' | 'list'>('grid');
  const [query, setQuery] = useState('');
  const [irDeviceId, setIrDeviceId] = useState<string | null>(null);
  const [editingDeviceId, setEditingDeviceId] = useState<string | null>(null);
  const [editName, setEditName] = useState('');
  const [editRoomId, setEditRoomId] = useState('');
  const [editError, setEditError] = useState('');
  const [editPending, setEditPending] = useState<{ traceparent: string; prevSeq: number } | null>(null);
  const [openMenuDeviceId, setOpenMenuDeviceId] = useState<string | null>(null);
  const [expandedDetails, setExpandedDetails] = useState<Record<string, boolean>>({});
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
        if (!matchesConnectivityFilter(d, statusFilter)) return false;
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

          <Select
            ariaLabel="Filter by adapter"
            variant="pill"
            value={adapterFilter}
            onChange={(next) => {
              setAdapterFilter(next as AdapterFilter);
              pagination.resetPage();
            }}
            options={[
              { value: 'all', label: 'All adapters' },
              { value: 'tuya-local', label: 'Tuya Local' },
              { value: 'tuya-cloud', label: 'Tuya Cloud' },
              { value: 'zigbee', label: 'Zigbee' },
              { value: 'mqtt', label: 'MQTT' },
            ]}
            className="border border-border"
          />

          <Select
            ariaLabel="Filter by status"
            variant="pill"
            value={statusFilter}
            onChange={(next) => {
              setStatusFilter(next as DeviceStatusFilter);
              pagination.resetPage();
            }}
            options={[
              { value: 'all', label: 'All statuses' },
              { value: 'online', label: 'Online (live)' },
              { value: 'offline', label: 'Offline (live)' },
              { value: 'cached_online', label: 'Cached: Online' },
              { value: 'cached_offline', label: 'Cached: Offline' },
              { value: 'unknown', label: 'Unknown / unobserved' },
              { value: 'cached', label: 'All cached (Cloud)' },
            ]}
            className="border border-border"
          />

          {state.cores.length > 0 && (
            <Select
              ariaLabel="Filter by Core node"
              variant="pill"
              value={coreFilter}
              onChange={(next) => {
                setCoreFilter(next);
                pagination.resetPage();
              }}
              options={[
                { value: 'all', label: 'All Cores' },
                ...state.cores.map((c) => ({ value: c.id, label: c.name })),
              ]}
              className="border border-border"
            />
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
          activeCoreId={state.activeCoreId}
          token={token}
          cloudRefreshPending={cloudRefreshPending}
          cloudGuardBlocked={cloudGuardBlocked}
          cloudCooldown={cloudCooldown}
          getIcon={getIcon}
          formatMetrics={formatDeviceSummary}
          onToggleDevice={onToggleDevice}
          onDeleteDevice={onDeleteDevice}
          onOpenIr={setIrDeviceId}
          onRefreshCloudDevice={onRefreshCloudDevice ? triggerCloudRefresh : undefined}
        />
      ) : (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
          {visibleDevices.map((device) => {
            const Icon = getIcon(device.category, device);
            const roomName = roomNameById.get(device.roomId) ?? 'Unassigned';
            const isControllable = deviceSupportsPower(device);
            const isIr = isIrRemoteDevice(device);
            const irInfo = getLocalIrAvailability(device, state.activeCoreId);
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
            const telemetryChips = getDeviceTelemetryChips(device);
            const connectivity = getDeviceConnectivity(device);
            const detailsOpen = Boolean(expandedDetails[device.id]);
            const menuOpen = openMenuDeviceId === device.id;
            const iconActive = isIr ? device.online : device.isOn;
            return (
              <div key={device.id} className="rk-card rk-card-hover p-5 flex flex-col justify-between gap-3.5 relative">
                <div className="flex items-start justify-between gap-2">
                  <div className="flex items-center gap-3 min-w-0">
                    <div
                      className={`w-10 h-10 rounded-full flex items-center justify-center shrink-0 ${
                        iconActive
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
                      <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-ink-muted">
                        <span className="truncate">{roomName} · {formatAdapterBadge(device)}</span>
                        <span
                          className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full text-[10px] font-semibold shrink-0 ${connectivity.badgeClass}`}
                        >
                          <span className={`w-1.5 h-1.5 rounded-full ${connectivity.dotClass}`} aria-hidden="true" />
                          <span>{connectivity.label}</span>
                        </span>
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

                <div className="rounded-2xl bg-surface-subtle px-3.5 py-2.5 flex flex-wrap items-center gap-x-4 gap-y-1.5 text-xs">
                  {telemetryChips.map((chip) => (
                    <span key={chip.label} className="inline-flex items-baseline gap-1.5 min-w-0">
                      <span className="text-[11px] text-ink-muted">{chip.label}</span>
                      <span className="font-semibold text-ink tabular-nums">{chip.value}</span>
                    </span>
                  ))}
                </div>

                {isTuya && device.tuyaMode === 'cloud' && (
                  <div className="flex flex-wrap items-center gap-2 text-[10px] text-ink-muted">
                    <span title={device.lastSeen || undefined}>Observed {device.lastSeen || 'never'}</span>
                    {cloudStale && <span className="px-1.5 py-0.5 rounded-full bg-warning-bg text-warning font-semibold">Stale cache</span>}
                    {device.tuyaCommand && (
                      <span className="px-1.5 py-0.5 rounded-full bg-secondary">
                        Command {device.tuyaCommand.status}{device.tuyaCommand.pending ? ' (pending)' : ''} → {String(device.tuyaCommand.desiredValue)}
                      </span>
                    )}
                  </div>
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

                {detailsOpen && (
                  <div className="rounded-xl bg-surface-subtle border border-border px-3 py-2 text-[10px] text-ink-muted space-y-1">
                    <div className="font-mono break-all">
                      Endpoint: {device.mqttTopic || device.tuyaLocalIp || device.tuyaDeviceId || 'local'}
                    </div>
                    <div className="font-mono break-all">
                      Raw: {formatRawTelemetry(device)}
                    </div>
                    {device.lastSeen && (
                      <div className="font-mono">Last seen: {device.lastSeen}</div>
                    )}
                  </div>
                )}

                <div className="flex items-center justify-between text-[11px] text-ink-muted gap-2 pt-0.5">
                  <div className="flex items-center gap-1.5 min-w-0 flex-wrap">
                    {isTuya && (
                      <span
                        className="px-2 py-0.5 rounded-full bg-success-bg text-success text-[10px] font-semibold"
                        title="Tuya Local and Tuya Cloud are independent integrations with independent IDs and credentials"
                      >
                        {device.tuyaMode === 'local' ? 'Local' : 'Cloud'}
                      </span>
                    )}
                    {irInfo.isTuyaLocal && (
                      <button
                        type="button"
                        disabled={!irInfo.supported}
                        onClick={() => {
                          if (irInfo.supported) setIrDeviceId(device.id);
                        }}
                        aria-label={irInfo.supported ? `Manage Local IR for ${device.name}` : `Local IR unavailable for ${device.name}`}
                        className={`px-2.5 py-1 rounded-full text-[10px] font-semibold transition-colors ${
                          irInfo.supported
                            ? 'bg-primary hover:bg-primary-hover text-on-primary'
                            : 'bg-disabled text-disabled-ink cursor-not-allowed'
                        }`}
                        title={irInfo.supported ? 'Open Local IR remote & learning' : irInfo.reason}
                      >
                        {irInfo.supported ? 'Open IR Remote' : 'Local IR'}
                      </button>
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
                        className="px-2.5 py-1 rounded-full bg-secondary hover:bg-secondary-hover text-[10px] font-semibold text-ink disabled:opacity-50"
                      >
                        {refreshPending ? 'Refreshing…' : 'Refresh Cloud'}
                      </button>
                    )}
                  </div>

                  <div className="flex items-center gap-1 shrink-0 relative">
                    <button
                      type="button"
                      onClick={() => onToggleFavorite(device.id)}
                      aria-label={`Star ${device.name}`}
                      aria-pressed={device.isFavorite}
                      className={`w-7 h-7 rounded-full flex items-center justify-center hover:bg-surface-subtle ${
                        device.isFavorite ? 'text-warning' : 'text-ink-subtle'
                      }`}
                    >
                      <Star className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      aria-label={`More actions for ${device.name}`}
                      aria-expanded={menuOpen}
                      aria-haspopup="menu"
                      onClick={() => setOpenMenuDeviceId(menuOpen ? null : device.id)}
                      className="w-7 h-7 rounded-full flex items-center justify-center text-ink-subtle hover:bg-surface-subtle hover:text-ink"
                    >
                      <MoreHorizontal className="w-4 h-4" />
                    </button>
                    {menuOpen && (
                      <div
                        role="menu"
                        aria-label={`Actions for ${device.name}`}
                        className="absolute right-0 bottom-8 z-20 w-40 rounded-2xl border border-border bg-surface p-1.5 shadow-popover space-y-0.5"
                      >
                        <button
                          type="button"
                          role="menuitem"
                          onClick={() => {
                            setExpandedDetails((prev) => ({ ...prev, [device.id]: !detailsOpen }));
                            setOpenMenuDeviceId(null);
                          }}
                          className="w-full text-left px-2.5 py-1.5 rounded-xl text-xs text-ink hover:bg-surface-subtle"
                        >
                          {detailsOpen ? 'Hide details' : 'View details'}
                        </button>
                        {onEditDevice && (
                          <button
                            type="button"
                            role="menuitem"
                            aria-label={`Edit ${device.name}`}
                            onClick={() => {
                              setOpenMenuDeviceId(null);
                              setEditingDeviceId(device.id);
                              setEditName(device.name);
                              setEditRoomId(device.roomId);
                              setEditError('');
                            }}
                            className="w-full text-left px-2.5 py-1.5 rounded-xl text-xs text-ink hover:bg-surface-subtle"
                          >
                            Edit device
                          </button>
                        )}
                        <button
                          type="button"
                          role="menuitem"
                          aria-label={`Remove ${device.name}`}
                          onClick={() => {
                            setOpenMenuDeviceId(null);
                            if (window.confirm(`Unlink ${device.name} from this workspace? This disables any active Tuya Local session but does not unpair or reset the physical device. You can restore the binding explicitly via Add Device > Removed devices.`)) {
                              onDeleteDevice(device.id);
                            }
                          }}
                          className="w-full text-left px-2.5 py-1.5 rounded-xl text-xs text-error hover:bg-error-bg inline-flex items-center gap-1.5"
                        >
                          <Trash2 className="w-3 h-3" />
                          Remove
                        </button>
                      </div>
                    )}
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}
      <DeviceEditModal
        device={editingDevice}
        rooms={state.rooms}
        editName={editName}
        setEditName={setEditName}
        editRoomId={editRoomId}
        setEditRoomId={setEditRoomId}
        editError={editError}
        pending={Boolean(editPending)}
        onClose={() => {
          setEditingDeviceId(null);
          setEditPending(null);
          setEditError('');
        }}
        onSave={() => {
          if (!editingDevice) return;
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
      />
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
