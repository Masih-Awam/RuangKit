import React, { lazy, Suspense, useEffect, useMemo, useState } from 'react';
import {
  Cpu,
  LayoutDashboard,
  MapPin,
  RefreshCw,
  Send,
  Trash2,
  Wrench,
} from 'lucide-react';
import { extractTraceId, formatIsoTime } from '@ruangkit/contracts';
import {
  AppState,
  CoreConsoleResult,
  CoreDbInspection,
  CoreLogModule,
} from '@ruangkit/contracts';
import { AvatarIllustration, ToggleSwitch } from '../../shared/ui/Primitives.tsx';
import {
  FormSkeleton,
  LazyChunkError,
  TableListSkeleton,
} from '../../shared/ui/Skeleton.tsx';
import { ErrorBoundary } from '../../app/ErrorBoundary.tsx';
import { Pagination, usePagination } from '../../shared/ui/Pagination.tsx';
import { useHardwareHub } from './useHardwareHub.ts';
import { HardwareOverviewPane } from './HardwareOverviewPane.tsx';
import type { HardwareHubViewProps } from './types.ts';

const HardwareCoreConsolePane = lazy(() =>
  import('./HardwareCoreConsolePane.tsx').then((module) => ({
    default: module.HardwareCoreConsolePane,
  }))
);
const HardwareCoreDbPane = lazy(() =>
  import('./HardwareCoreDbPane.tsx').then((module) => ({
    default: module.HardwareCoreDbPane,
  }))
);

const HARDWARE_PAGE_SIZES = [25, 50, 100] as const;
const MCU_PAGE_SIZES = [20, 50, 100] as const;



export const HardwareHubView: React.FC<HardwareHubViewProps> = ({
  state,
  onUpdateVirtualPin,
  onPublishMqtt,
  onAddCore,
  onConfigureCore,
  onSyncCore,
  onClearCoreLogs,
  onInspectCoreDb,
  onRunCoreConsole,
  onStartPermitJoin,
  onNotifyError,
  onOpenConnections,
  onOpenObservability,
}) => {
  const hub = useHardwareHub({
    state,
    onInspectCoreDb,
    onRunCoreConsole,
    onPublishMqtt,
    onNotifyError,
  });
  const [nodeQuery, setNodeQuery] = useState('');
  const packetPagination = usePagination({
    totalItems: hub.scopedPackets.length,
    initialPageSize: 25,
    pageSizeOptions: HARDWARE_PAGE_SIZES,
  });
  const logPagination = usePagination({
    totalItems: hub.scopedLogs.length,
    initialPageSize: 25,
    pageSizeOptions: HARDWARE_PAGE_SIZES,
  });
  const filteredMcus = useMemo(() => {
    const query = nodeQuery.trim().toLowerCase();
    if (!query) return hub.scopedMcus;
    return hub.scopedMcus.filter(
      (mcu) =>
        mcu.name.toLowerCase().includes(query) ||
        (mcu.mqttTopic?.toLowerCase().includes(query) ?? false) ||
        (mcu.boardModel?.toLowerCase().includes(query) ?? false)
    );
  }, [hub.scopedMcus, nodeQuery]);
  const mcuPagination = usePagination({
    totalItems: filteredMcus.length,
    initialPageSize: 20,
    pageSizeOptions: MCU_PAGE_SIZES,
  });
  const visiblePackets = packetPagination.slicePage(hub.scopedPackets);
  const visibleLogs = logPagination.slicePage(hub.scopedLogs);
  const visibleMcus = mcuPagination.slicePage(filteredMcus);

  useEffect(() => {
    packetPagination.resetPage();
    logPagination.resetPage();
    mcuPagination.resetPage();
  }, [state.activeCoreId, packetPagination.resetPage, logPagination.resetPage, mcuPagination.resetPage]);

  return (
    <div className="space-y-5 pb-24 md:pb-6 rk-animate-in">
      <div>
        <h1 className="text-[22px] font-semibold text-ink tracking-[-0.015em]">
          Hubs
        </h1>
        <p className="text-xs text-ink-muted font-mono">
          {hub.activeCore ? `${hub.activeCore.name} · ${state.coreStatus.status}` : 'No Hub'} · Cloud MQTT{' '}
          {state.cloudMqtt?.status || 'unconfigured'}
        </p>
      </div>

      {/* Progressive Disclosure Tabs */}
      <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar pb-1" role="tablist" aria-label="Hubs sections">
        {(
          [
            { id: 'overview', label: 'Overview', icon: LayoutDashboard },
            { id: 'hardware', label: 'Hardware', icon: Cpu },
            { id: 'map', label: 'Map', icon: MapPin },
            { id: 'advanced', label: 'Advanced', icon: Wrench },
          ] as const
        ).map((tab) => {
          const Icon = tab.icon;
          const active = hub.subTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={active}
              onClick={() => hub.setSubTab(tab.id)}
              className={`inline-flex items-center gap-1.5 px-4 py-2 rounded-full text-xs font-semibold transition-colors whitespace-nowrap ${
                active
                  ? 'border border-selected-border bg-selected text-ink'
                  : 'bg-surface text-ink-muted hover:text-ink border border-border-strong'
              }`}
            >
              <Icon className="w-3.5 h-3.5" />
              {tab.label}
            </button>
          );
        })}
      </div>

      {/* TAB 1: Overview (Default) */}
      {hub.subTab === 'overview' && (
        <HardwareOverviewPane
          state={state}
          activeCore={hub.activeCore}
          scopedMcus={hub.scopedMcus}
          onAddCore={onAddCore}
          onConfigureCore={onConfigureCore}
          onSyncCore={onSyncCore}
          onOpenConnections={onOpenConnections}
          onOpenObservability={onOpenObservability}
          onOpenHardwareTab={() => hub.setSubTab('hardware')}
          onOpenAdvancedTab={() => hub.setSubTab('advanced')}
        />
      )}

      {/* TAB 4: Advanced Diagnostics (MQTT Live, Core Logs, Database, Console) */}
      {hub.subTab === 'advanced' && (
        <div className="space-y-4">
          <div className="rk-card p-4 flex flex-wrap items-center justify-between gap-3">
            <div className="inline-flex rounded-full bg-secondary p-0.5 flex-wrap" role="tablist" aria-label="Advanced diagnostics">
              {(
                [
                  { id: 'stream', label: 'MQTT Live' },
                  { id: 'logs', label: 'Core Logs' },
                  { id: 'db', label: 'Database' },
                  { id: 'console', label: 'Console' },
                ] as const
              ).map((pane) => (
                <button
                  key={pane.id}
                  type="button"
                  role="tab"
                  aria-selected={hub.corePane === pane.id}
                  onClick={async () => {
                    hub.setCorePane(pane.id);
                    if (pane.id === 'db' && state.activeCoreId && state.coreStatus.status === 'connected') {
                      await hub.inspectDb(hub.dbTable);
                    }
                  }}
                  className={`px-3.5 py-1.5 rounded-full text-xs font-semibold transition-colors ${
                    hub.corePane === pane.id
                      ? 'bg-selected text-ink'
                      : 'text-ink-muted hover:text-ink'
                  }`}
                >
                  {pane.label}
                </button>
              ))}
            </div>
            <div className="flex flex-wrap items-center gap-2 text-xs">
              {onOpenConnections && (
                <button
                  type="button"
                  onClick={onOpenConnections}
                  className="text-ink-muted hover:text-ink font-semibold"
                >
                  Settings → Connections
                </button>
              )}
              {onOpenObservability && (
                <button
                  type="button"
                  onClick={onOpenObservability}
                  className="text-ink-muted hover:text-ink font-semibold"
                >
                  Observability
                </button>
              )}
            </div>
          </div>

          {hub.corePane === 'stream' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
          <section className="lg:col-span-5 rk-card p-5 space-y-4">
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-semibold text-ink">Publish</h2>
              <button
                type="button"
                onClick={() => onStartPermitJoin(state.activeCoreId)}
                className="text-xs font-semibold text-accent hover:underline"
              >
                Zigbee Join
              </button>
            </div>

            <form onSubmit={hub.handlePublish} className="space-y-3" noValidate>
              <div>
                <label htmlFor="pub-topic" className="block text-[11px] font-semibold text-ink-muted mb-1">
                  Topic
                </label>
                <input
                  id="pub-topic"
                  type="text"
                  aria-invalid={Boolean(hub.pubErrors.topic)}
                  value={hub.pubTopic}
                  onChange={(e) => hub.setPubTopic(e.target.value)}
                  placeholder="topic/set"
                  className={`w-full px-3 py-2 rounded-xl bg-surface-subtle text-ink placeholder:text-ink-subtle border text-xs font-mono focus:border-focus focus:ring-2 focus:ring-focus ${
                    hub.pubErrors.topic ? 'border-error' : 'border-border-strong'
                  }`}
                />
                {hub.pubErrors.topic && (
                  <p role="alert" className="mt-1 text-[11px] text-error font-medium">
                    {hub.pubErrors.topic}
                  </p>
                )}
              </div>
              <div>
                <label htmlFor="pub-payload" className="block text-[11px] font-semibold text-ink-muted mb-1">
                  JSON
                </label>
                <textarea
                  id="pub-payload"
                  rows={3}
                  aria-invalid={Boolean(hub.pubErrors.payload)}
                  value={hub.pubPayload}
                  onChange={(e) => hub.setPubPayload(e.target.value)}
                  placeholder='{"state": true}'
                  className={`w-full px-3 py-2 rounded-xl bg-surface-subtle text-ink placeholder:text-ink-subtle border text-xs font-mono focus:border-focus focus:ring-2 focus:ring-focus ${
                    hub.pubErrors.payload ? 'border-error' : 'border-border-strong'
                  }`}
                />
                {hub.pubErrors.payload && (
                  <p role="alert" className="mt-1 text-[11px] text-error font-medium">
                    {hub.pubErrors.payload}
                  </p>
                )}
              </div>
              <button
                type="submit"
                className="w-full py-2.5 rounded-full bg-primary hover:bg-primary-hover text-on-primary text-xs font-semibold inline-flex items-center justify-center gap-1.5 transition-colors"
              >
                <Send className="w-3.5 h-3.5" /> Send MQTT
              </button>
            </form>

            <div className="pt-3 border-t border-border text-xs text-ink-muted space-y-1">
              <div className="flex justify-between">
                <span>Topics</span>
                <span className="font-semibold text-ink tabular-nums">
                  {state.mqttStatus.topicsSeen.length}
                </span>
              </div>
              <div className="flex justify-between">
                <span>Messages</span>
                <span className="font-semibold text-ink tabular-nums">
                  {state.mqttStatus.messageCount}
                </span>
              </div>
            </div>
          </section>

          <section className="lg:col-span-7 rk-card p-5 space-y-3">
            <h2 className="text-sm font-semibold text-ink">Live Stream</h2>
            {hub.scopedPackets.length === 0 ? (
              <div className="py-12 text-center text-xs text-ink-muted">
                Waiting for {hub.activeCore?.name || 'Core'} telemetry...
              </div>
            ) : (
              <>
                <div className="space-y-2 max-h-[420px] overflow-y-auto pr-1">
                  {visiblePackets.map((pkt) => (
                    <div
                      key={pkt.id}
                      className="rounded-2xl bg-surface-subtle px-3.5 py-2.5 flex items-center justify-between gap-3"
                    >
                      <div className="min-w-0">
                        <div className="text-xs font-mono font-semibold text-ink truncate">
                          {pkt.topic}
                        </div>
                        <div className="text-[11px] text-ink-muted truncate">{pkt.summary}</div>
                      </div>
                      <div className="text-right shrink-0 font-mono">
                        <div className="text-[11px] text-ink">{formatIsoTime(pkt.timestamp)}</div>
                        <div className="text-[10px] text-ink-muted">
                          {extractTraceId(pkt.traceparent)}
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
                <Pagination
                  page={packetPagination.page}
                  pageCount={packetPagination.pageCount}
                  pageSize={packetPagination.pageSize}
                  totalItems={hub.scopedPackets.length}
                  pageSizeOptions={HARDWARE_PAGE_SIZES}
                  onPageChange={packetPagination.setPage}
                  onPageSizeChange={packetPagination.setPageSize}
                />
              </>
            )}
          </section>
        </div>
      )}

      {hub.corePane !== 'stream' && (
        <section className="rk-card p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2.5">
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <span
                  className={`w-2.5 h-2.5 rounded-full ${
                    state.coreStatus.status === 'connected' ? 'bg-accent' : 'bg-error-solid'
                  }`}
                />
                <h2 className="text-sm font-semibold text-ink">
                  {hub.activeCore?.name || 'RuangKitCore'} · {state.coreStatus.status}
                </h2>
                {state.coreStatus.latencyMs !== undefined && (
                  <span className="text-[11px] font-mono text-ink-muted">
                    {state.coreStatus.latencyMs}ms
                  </span>
                )}
              </div>
              <p className="text-[11px] text-ink-muted font-mono truncate mt-0.5">
                {state.coreStatus.urlDisplay || 'Connect RuangKitCore URL'}
              </p>
            </div>

            <div className="flex items-center gap-2 flex-wrap">
              {state.coreStatus.status === 'connected' && (
                <>
                  <button
                    type="button"
                    onClick={() => onSyncCore(state.activeCoreId)}
                    className="inline-flex items-center gap-1 px-3 py-1.5 rounded-full bg-secondary text-ink text-xs font-semibold hover:bg-secondary-hover transition-colors"
                  >
                    <RefreshCw className="w-3.5 h-3.5" /> Sync
                  </button>
                  {hub.corePane === 'logs' && (
                    <button
                      type="button"
                      onClick={() => onClearCoreLogs(state.activeCoreId)}
                      className="inline-flex items-center gap-1 px-3 py-1.5 rounded-full bg-secondary text-ink-muted text-xs font-semibold hover:text-ink transition-colors"
                    >
                      <Trash2 className="w-3.5 h-3.5" /> Clear
                    </button>
                  )}
                </>
              )}
              <button
                type="button"
                onClick={() => (hub.activeCore ? onConfigureCore(hub.activeCore.id) : onAddCore())}
                className="px-3.5 py-1.5 rounded-full bg-primary hover:bg-primary-hover text-on-primary text-xs font-semibold transition-colors"
              >
                {hub.activeCore ? 'Core Setup' : 'Add Core'}
              </button>
            </div>
          </div>

          {hub.corePane === 'logs' && (
            <>
              <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar">
                {(['all', 'cloud-mqtt', 'mqtt', 'tuya-cloud', 'tuya-local', 'zigbee', 'http', 'system'] as const).map((mod) => (
                  <button
                    key={mod}
                    type="button"
                    onClick={() => {
                      hub.setCoreModuleFilter(mod);
                      logPagination.resetPage();
                    }}
                    className={`px-3 py-1 rounded-full text-[11px] font-semibold whitespace-nowrap transition-colors ${
                      hub.coreModuleFilter === mod
                        ? 'border border-selected-border bg-selected text-ink'
                        : 'bg-secondary text-ink-muted hover:text-ink'
                    }`}
                  >
                    {mod}
                  </button>
                ))}
              </div>

              {hub.scopedLogs.length === 0 ? (
                <div className="py-12 text-center text-xs text-ink-muted">
                  {state.coreStatus.status === 'connected'
                    ? 'No Core logs yet.'
                    : 'Connect RuangKitCore to manage MQTT, Tuya, and Zigbee.'}
                </div>
              ) : (
                <>
                  <div className="space-y-2 max-h-[420px] overflow-y-auto pr-1">
                    {visibleLogs.map((entry) => (
                      <div
                        key={entry.id}
                        className="rounded-2xl bg-surface-subtle px-3.5 py-2.5 flex items-center justify-between gap-3"
                      >
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5 flex-wrap">
                            <span
                              className={`px-2 py-0.5 rounded-full text-[10px] font-bold uppercase ${
                                entry.level === 'error'
                                  ? 'border border-error-border bg-error-bg text-error'
                                  : entry.level === 'warn'
                                  ? 'border border-warning-border bg-warning-bg text-warning'
                                  : 'border border-success-border bg-success-bg text-success'
                              }`}
                            >
                              {entry.level}
                            </span>
                            <span className="px-2 py-0.5 rounded-full bg-surface text-[10px] font-mono font-semibold text-ink">
                              {entry.module}
                            </span>
                            {entry.deviceId && (
                              <span className="text-[11px] font-mono text-accent truncate">
                                {entry.deviceId}
                              </span>
                            )}
                          </div>
                          <div className="text-xs text-ink mt-1 break-words">{entry.message}</div>
                        </div>
                        <div className="text-right shrink-0 font-mono">
                          <div className="text-[11px] text-ink">{formatIsoTime(entry.timestamp)}</div>
                          <div className="text-[10px] text-ink-muted">
                            {extractTraceId(entry.traceparent)}
                          </div>
                        </div>
                      </div>
                    ))}
                  </div>
                  <Pagination
                    page={logPagination.page}
                    pageCount={logPagination.pageCount}
                    pageSize={logPagination.pageSize}
                    totalItems={hub.scopedLogs.length}
                    pageSizeOptions={HARDWARE_PAGE_SIZES}
                    onPageChange={logPagination.setPage}
                    onPageSizeChange={logPagination.setPageSize}
                  />
                </>
              )}
            </>
          )}

          {hub.corePane === 'console' && (
            <ErrorBoundary
              fallback={
                <LazyChunkError
                  modal={false}
                  label="Core console failed to load"
                  closeLabel="Back to Core logs"
                  onClose={() => hub.setCorePane('logs')}
                />
              }
            >
              <Suspense fallback={<FormSkeleton label="Loading Core console" />}>
                <HardwareCoreConsolePane
                  activeCoreName={hub.activeCore?.name}
                  activeCoreUrlSet={Boolean(hub.activeCore?.urlSet)}
                  connected={state.coreStatus.status === 'connected'}
                  hasActiveCore={Boolean(state.activeCoreId)}
                  consoleCmd={hub.consoleCmd}
                  setConsoleCmd={hub.setConsoleCmd}
                  consoleError={hub.consoleError}
                  setConsoleError={hub.setConsoleError}
                  consoleRunning={hub.consoleRunning}
                  consoleHistory={hub.consoleHistory}
                  clearConsoleHistory={hub.clearConsoleHistory}
                  runConsole={hub.runConsole}
                  onNotifyError={onNotifyError}
                />
              </Suspense>
            </ErrorBoundary>
          )}

          {hub.corePane === 'db' && (
            <ErrorBoundary
              fallback={
                <LazyChunkError
                  modal={false}
                  label="Database preview failed to load"
                  closeLabel="Back to Core logs"
                  onClose={() => hub.setCorePane('logs')}
                />
              }
            >
              <Suspense fallback={<TableListSkeleton label="Loading Core database preview" />}>
                <HardwareCoreDbPane
                  activeCoreUrlSet={Boolean(hub.activeCore?.urlSet)}
                  connected={state.coreStatus.status === 'connected'}
                  hasActiveCore={Boolean(state.activeCoreId)}
                  dbLoading={hub.dbLoading}
                  dbSnapshot={hub.dbSnapshot}
                  dbTable={hub.dbTable}
                  setDbTable={hub.setDbTable}
                  inspectDb={hub.inspectDb}
                />
              </Suspense>
            </ErrorBoundary>
          )}
        </section>
      )}
        </div>
      )}

      {/* TAB 2: Hardware Nodes & Virtual Pins */}
      {hub.subTab === 'hardware' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
          <div className="lg:col-span-4 space-y-2.5">
            {hub.scopedMcus.length === 0 ? (
              <div className="rk-card p-6 space-y-2">
                <div className="text-xs font-semibold text-ink">No hardware nodes registered yet</div>
                <p className="text-xs text-ink-muted">
                  Connect your hub in Settings → Connections or inspect incoming telemetry in Advanced → MQTT Live.
                </p>
              </div>
            ) : (
              <>
                <input
                  type="search"
                  value={nodeQuery}
                  onChange={(event) => {
                    setNodeQuery(event.target.value);
                    mcuPagination.resetPage();
                  }}
                  placeholder="Search nodes..."
                  aria-label="Search nodes"
                  className="w-full px-3.5 py-2 rounded-full bg-surface text-xs text-ink placeholder:text-ink-subtle border border-border rk-pill-shadow"
                />
                {filteredMcus.length === 0 ? (
                  <div className="rk-card p-6 text-xs text-ink-muted">No matching nodes.</div>
                ) : (
                  visibleMcus.map((mcu) => (
                    <button
                      key={mcu.id}
                      type="button"
                      onClick={() => hub.setSelectedMcuId(mcu.id)}
                      className={`w-full rk-card p-4 text-left transition-all ${
                        hub.selectedMcu?.id === mcu.id ? 'ring-2 ring-focus' : ''
                      }`}
                    >
                      <div className="flex items-center justify-between">
                        <span className="text-sm font-semibold text-ink">{mcu.name}</span>
                        <span className="text-[11px] font-semibold text-accent">
                          {mcu.pins.length} pins
                        </span>
                      </div>
                      <div className="text-[11px] text-ink-muted font-mono truncate mt-0.5">
                        {mcu.mqttTopic || mcu.boardModel}
                      </div>
                    </button>
                  ))
                )}
                <Pagination
                  page={mcuPagination.page}
                  pageCount={mcuPagination.pageCount}
                  pageSize={mcuPagination.pageSize}
                  totalItems={filteredMcus.length}
                  pageSizeOptions={MCU_PAGE_SIZES}
                  onPageChange={mcuPagination.setPage}
                  onPageSizeChange={mcuPagination.setPageSize}
                />
              </>
            )}
          </div>

          <div className="lg:col-span-8">
            {hub.selectedMcu ? (
              <div className="rk-card p-5 space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="min-w-0">
                    <h2 className="text-base font-semibold text-ink truncate">{hub.selectedMcu.name}</h2>
                    <div className="text-xs text-ink-muted font-mono truncate">{hub.selectedMcu.mqttTopic}</div>
                  </div>
                  <span className="px-3 py-1 rounded-full bg-success-bg text-success text-xs font-semibold shrink-0">
                    {hub.selectedMcu.firmware}
                  </span>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  {hub.selectedMcu.pins.map((pin) => (
                    <div key={pin.pin} className="rounded-2xl bg-surface-subtle p-3.5 flex items-center justify-between gap-2">
                      <div className="min-w-0">
                        <div className="text-xs font-semibold text-ink truncate">
                          {pin.pin} · {pin.label}
                        </div>
                        <div className="text-sm font-bold text-ink tabular-nums mt-0.5">
                          {typeof pin.value === 'boolean'
                            ? pin.value
                              ? 'ON'
                              : 'OFF'
                            : `${pin.value} ${pin.unit ?? ''}`.trim()}
                        </div>
                      </div>
                      {pin.direction === 'bidirectional' && typeof pin.value === 'boolean' && (
                        <ToggleSwitch
                          checked={pin.value}
                          onChange={() => onUpdateVirtualPin(hub.selectedMcu.id, pin.pin, !pin.value)}
                          ariaLabel={`Toggle ${pin.label}`}
                          size="sm"
                        />
                      )}
                    </div>
                  ))}
                </div>
              </div>
            ) : (
              <div className="rk-card p-10 text-center text-xs text-ink-muted">
                Select a node.
              </div>
            )}
          </div>
        </div>
      )}

      {/* TAB 4: Spatial Floorplan Map */}
      {hub.subTab === 'map' && (
        <section className="rk-card overflow-hidden">
          <div className="relative w-full aspect-[4/3] sm:aspect-[16/10] min-h-[300px] max-h-[460px] bg-canvas overflow-hidden">
            <svg
              viewBox="0 0 1000 560"
              preserveAspectRatio="none"
              className="absolute inset-0 w-full h-full pointer-events-none"
              aria-hidden="true"
            >
              <rect width="1000" height="560" className="fill-canvas" />
              <rect
                x="40"
                y="40"
                width="920"
                height="480"
                rx="28"
                strokeWidth="3"
                className="fill-surface stroke-border-strong"
              />
              <line
                x1="40"
                y1="280"
                x2="960"
                y2="280"
                strokeWidth="2"
                strokeDasharray="8 8"
                className="stroke-border"
              />
              <line
                x1="500"
                y1="40"
                x2="500"
                y2="520"
                strokeWidth="2"
                strokeDasharray="8 8"
                className="stroke-border"
              />
            </svg>

            <div className="relative z-10 w-full h-full">
              {state.rooms.map((room, idx) => {
                const left = room.mapX || 18 + (idx % 3) * 30;
                const top = room.mapY || 22 + Math.floor(idx / 3) * 32;
                return (
                  <div
                    key={room.id}
                    style={{ left: `${left}%`, top: `${top}%` }}
                    className="absolute -translate-x-1/2 -translate-y-1/2 pointer-events-none"
                  >
                    <span className="px-2.5 py-1 rounded-full bg-secondary border border-border-strong text-[10px] font-bold uppercase tracking-wider text-ink-muted">
                      {room.name}
                    </span>
                  </div>
                );
              })}

              {state.rooms.length === 0 && hub.scopedMcus.length === 0 && state.members.length === 0 && (
                <div className="absolute inset-0 flex items-center justify-center text-xs text-ink-muted">
                  No rooms or hardware nodes configured yet.
                </div>
              )}

              {hub.scopedMcus.map((mcu) => (
                <button
                  key={mcu.id}
                  type="button"
                  onClick={() => hub.setSelectedMapEntity(mcu.id)}
                  style={{ left: `${mcu.mapX}%`, top: `${mcu.mapY}%` }}
                  className="absolute -translate-x-1/2 -translate-y-1/2 flex flex-col items-center"
                >
                  <div
                    className={`w-8 h-8 sm:w-10 sm:h-10 rounded-full bg-surface shadow-md border-2 flex items-center justify-center ${
                      hub.selectedMapEntity === mcu.id ? 'border-accent' : 'border-ink'
                    }`}
                  >
                    <Cpu className="w-4 h-4 text-ink" />
                  </div>
                  <span className="mt-1 bg-surface/95 px-2 py-0.5 rounded-full text-[10px] font-semibold text-ink whitespace-nowrap">
                    {mcu.name}
                  </span>
                </button>
              ))}

              {state.members.map((member) => (
                <button
                  key={member.id}
                  type="button"
                  onClick={() => hub.setSelectedMapEntity(member.id)}
                  style={{ left: `${member.mapX}%`, top: `${member.mapY}%` }}
                  className="absolute -translate-x-1/2 -translate-y-1/2 flex flex-col items-center"
                >
                  <div className="p-0.5 rounded-full bg-surface shadow-popover border-2 border-accent">
                    <AvatarIllustration variant={member.avatarVariant} size={24} />
                  </div>
                  <span className="mt-1 border border-selected-border bg-selected px-2 py-0.5 rounded-full text-[9px] font-semibold text-ink whitespace-nowrap">
                    {member.name.split(' ')[0]}
                  </span>
                </button>
              ))}
            </div>
          </div>
        </section>
      )}
    </div>
  );
};
