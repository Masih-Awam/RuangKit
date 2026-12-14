import React, { useState } from 'react';
import {
  Cpu,
  Database,
  HardDrive,
  MapPin,
  Plus,
  Radio,
  RefreshCw,
  Send,
  Server,
  Terminal,
  Trash2,
} from 'lucide-react';
import { extractTraceId, formatIsoTime } from '../../domain/standards';
import {
  AppState,
  CoreConsoleResult,
  CoreDbInspection,
  CoreLogModule,
} from '../../types/iot';
import { AvatarIllustration, ToggleSwitch } from '../ui/Primitives';

interface HardwareHubViewProps {
  state: AppState;
  onUpdateVirtualPin: (mcuId: string, pinName: string, value: number | boolean | string) => void;
  onPublishMqtt: (topic: string, payload: Record<string, unknown>, coreId?: string) => void;
  onConfigureMqtt: () => void;
  onSelectCore: (coreId: string) => void;
  onAddCore: () => void;
  onConfigureCore: (coreId?: string) => void;
  onSyncCore: (coreId?: string) => void;
  onClearCoreLogs: (coreId?: string) => void;
  onInspectCoreDb: (
    coreId: string,
    table?: string,
    limit?: number
  ) => Promise<CoreDbInspection | null>;
  onRunCoreConsole: (coreId: string, command: string) => Promise<CoreConsoleResult | null>;
  onStartPermitJoin: (coreId?: string) => void;
  onOpenProvision: () => void;
  onOpenAddWidget: () => void;
  onNotifyError: (title: string, message?: string) => void;
}

type HubSubTab = 'stream' | 'core' | 'nodes' | 'map';

export const HardwareHubView: React.FC<HardwareHubViewProps> = ({
  state,
  onUpdateVirtualPin,
  onPublishMqtt,
  onConfigureMqtt,
  onSelectCore,
  onAddCore,
  onConfigureCore,
  onSyncCore,
  onClearCoreLogs,
  onInspectCoreDb,
  onRunCoreConsole,
  onStartPermitJoin,
  onOpenProvision,
  onOpenAddWidget,
  onNotifyError,
}) => {
  const [subTab, setSubTab] = useState<HubSubTab>('stream');
  const [corePane, setCorePane] = useState<'logs' | 'console' | 'db'>('logs');
  const [coreModuleFilter, setCoreModuleFilter] = useState<'all' | CoreLogModule>('all');
  const [consoleCmd, setConsoleCmd] = useState('status');
  const [consoleError, setConsoleError] = useState('');
  const [consoleRunning, setConsoleRunning] = useState(false);
  const [consoleHistory, setConsoleHistory] = useState<CoreConsoleResult[]>([]);
  const [dbTable, setDbTable] = useState('core_logs');
  const [dbLoading, setDbLoading] = useState(false);
  const [dbSnapshot, setDbSnapshot] = useState<CoreDbInspection | null>(null);
  const [selectedMcuId, setSelectedMcuId] = useState<string>(
    state.microcontrollers[0]?.id ?? ''
  );
  const [pubTopic, setPubTopic] = useState('');
  const [pubPayload, setPubPayload] = useState('');
  const [pubErrors, setPubErrors] = useState<Record<string, string>>({});
  const [selectedMapEntity, setSelectedMapEntity] = useState<string | null>(null);

  const activeCore =
    state.cores.find((c) => c.id === state.activeCoreId) ?? state.cores[0];

  const scopedMcus = state.microcontrollers.filter(
    (m) => !m.coreId || m.coreId === state.activeCoreId
  );
  const selectedMcu = scopedMcus.find((m) => m.id === selectedMcuId) ?? scopedMcus[0];

  const scopedPackets = state.mqttEvents.filter(
    (pkt) => !pkt.coreId || pkt.coreId === state.activeCoreId
  );
  const scopedLogs = state.coreLogs.filter(
    (l) =>
      (!l.coreId || l.coreId === state.activeCoreId) &&
      (coreModuleFilter === 'all' || l.module === coreModuleFilter)
  );

  const handlePublish = (e: React.FormEvent) => {
    e.preventDefault();
    const errs: Record<string, string> = {};
    if (!pubTopic.trim()) {
      errs.topic = 'Topic required.';
    }
    let parsedObj: Record<string, unknown> | null = null;
    try {
      const parsed = JSON.parse(pubPayload);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        errs.payload = 'JSON object required.';
      } else {
        parsedObj = parsed as Record<string, unknown>;
      }
    } catch {
      errs.payload = 'Valid JSON required.';
    }

    if (Object.keys(errs).length > 0 || !parsedObj) {
      const msg = Object.values(errs)[0] || 'Invalid publish input.';
      setPubErrors(errs);
      onNotifyError('Invalid MQTT form', msg);
      return;
    }

    setPubErrors({});
    onPublishMqtt(pubTopic.trim(), parsedObj, state.activeCoreId);
  };

  return (
    <div className="space-y-5 pb-24 md:pb-6 rk-animate-in">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-[22px] font-semibold text-[#1A1C20] tracking-[-0.015em]">
            Hardware Hub
          </h1>
          <p className="text-xs text-[#8C92A0] font-mono">
            {activeCore ? `${activeCore.name} · ${state.coreStatus.status}` : 'No Core'} · Cloud MQTT{' '}
            {state.cloudMqtt?.status || 'unconfigured'}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => (activeCore ? onConfigureCore(activeCore.id) : onAddCore())}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-full bg-white text-xs font-semibold text-[#1A1C20] shadow-[0_2px_10px_rgba(20,24,38,0.035)]"
          >
            <span
              className={`w-2 h-2 rounded-full ${
                !activeCore
                  ? 'bg-[#B4BAC6]'
                  : state.coreStatus.status === 'connected'
                  ? 'bg-[#169C57]'
                  : 'bg-[#F98B2B]'
              }`}
            />
            <HardDrive className="w-3.5 h-3.5" /> {activeCore ? 'Core' : 'Add Core'}
          </button>
          <button
            type="button"
            onClick={onConfigureMqtt}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-full bg-white text-xs font-semibold text-[#1A1C20] shadow-[0_2px_10px_rgba(20,24,38,0.035)]"
          >
            <Server className="w-3.5 h-3.5" /> Cloud Broker
          </button>
          {activeCore && (
            <button
              type="button"
              onClick={() => onSyncCore(activeCore.id)}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-full bg-white text-xs font-semibold text-[#1A1C20] shadow-[0_2px_10px_rgba(20,24,38,0.035)]"
            >
              <RefreshCw className="w-3.5 h-3.5" /> Sync Core
            </button>
          )}
          <button
            type="button"
            onClick={onOpenAddWidget}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-full bg-white text-xs font-semibold text-[#1A1C20] shadow-[0_2px_10px_rgba(20,24,38,0.035)]"
          >
            <Plus className="w-3.5 h-3.5" /> Pin
          </button>
          <button
            type="button"
            onClick={onOpenProvision}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-full bg-[#1A1C20] text-white text-xs font-semibold"
          >
            <Plus className="w-3.5 h-3.5" /> Add
          </button>
        </div>
      </div>

      {/* Multi-Core Switcher Strip */}
      <div className="flex items-center gap-2 overflow-x-auto no-scrollbar pb-0.5">
        {state.cores.map((core) => {
          const isActive = core.id === state.activeCoreId;
          return (
            <button
              key={core.id}
              type="button"
              onClick={() => onSelectCore(core.id)}
              className={`inline-flex items-center gap-2 px-3.5 py-1.5 rounded-full text-xs font-semibold transition-all whitespace-nowrap shrink-0 ${
                isActive
                  ? 'bg-[#1A1C20] text-white shadow-xs'
                  : 'bg-white text-[#5A606D] hover:text-[#1A1C20]'
              }`}
            >
              <span
                className={`w-2 h-2 rounded-full ${
                  core.status === 'connected' ? 'bg-[#22C55E]' : 'bg-[#F98B2B]'
                }`}
              />
              <span>{core.name}</span>
              <span className={`text-[10px] font-mono ${isActive ? 'text-white/70' : 'text-[#8C92A0]'}`}>
                {core.deviceCount}
              </span>
            </button>
          );
        })}
        <button
          type="button"
          onClick={onAddCore}
          className="inline-flex items-center gap-1 px-3 py-1.5 rounded-full bg-[#EAF1FF] text-[#4B76F2] text-xs font-semibold whitespace-nowrap shrink-0"
        >
          <Plus className="w-3.5 h-3.5" /> Core
        </button>
      </div>

      {/* Sub-Tabs */}
      <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar pb-1">
        {(
          [
            { id: 'stream', label: 'MQTT Live', icon: Radio },
            { id: 'core', label: 'Core Logs', icon: Terminal },
            { id: 'nodes', label: 'Nodes', icon: Cpu },
            { id: 'map', label: 'Spatial Map', icon: MapPin },
          ] as const
        ).map((tab) => {
          const Icon = tab.icon;
          const active = subTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => setSubTab(tab.id)}
              className={`inline-flex items-center gap-1.5 px-4 py-2 rounded-full text-xs font-semibold transition-colors whitespace-nowrap ${
                active ? 'bg-[#1A1C20] text-white' : 'bg-white text-[#7C828E] hover:text-[#1A1C20]'
              }`}
            >
              <Icon className="w-3.5 h-3.5" />
              {tab.label}
            </button>
          );
        })}
      </div>

      {/* TAB 1: Live MQTT Stream & Command Publisher */}
      {subTab === 'stream' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
          <section className="lg:col-span-5 rk-card p-5 space-y-4">
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-semibold text-[#1A1C20]">Publish</h2>
              <button
                type="button"
                onClick={() => onStartPermitJoin(state.activeCoreId)}
                className="text-xs font-semibold text-[#5B86FF]"
              >
                Zigbee Join
              </button>
            </div>

            <form onSubmit={handlePublish} className="space-y-3" noValidate>
              <div>
                <label htmlFor="pub-topic" className="block text-[11px] font-semibold text-[#8C92A0] mb-1">
                  Topic
                </label>
                <input
                  id="pub-topic"
                  type="text"
                  aria-invalid={Boolean(pubErrors.topic)}
                  value={pubTopic}
                  onChange={(e) => setPubTopic(e.target.value)}
                  placeholder="topic/set"
                  className={`w-full px-3 py-2 rounded-xl bg-[#F8F9FC] border text-xs font-mono ${
                    pubErrors.topic ? 'border-[#D93025]' : 'border-[#E3E7F0]'
                  }`}
                />
                {pubErrors.topic && (
                  <p role="alert" className="mt-1 text-[11px] text-[#D93025] font-medium">
                    {pubErrors.topic}
                  </p>
                )}
              </div>
              <div>
                <label htmlFor="pub-payload" className="block text-[11px] font-semibold text-[#8C92A0] mb-1">
                  JSON
                </label>
                <textarea
                  id="pub-payload"
                  rows={3}
                  aria-invalid={Boolean(pubErrors.payload)}
                  value={pubPayload}
                  onChange={(e) => setPubPayload(e.target.value)}
                  placeholder='{"state": true}'
                  className={`w-full px-3 py-2 rounded-xl bg-[#F8F9FC] border text-xs font-mono ${
                    pubErrors.payload ? 'border-[#D93025]' : 'border-[#E3E7F0]'
                  }`}
                />
                {pubErrors.payload && (
                  <p role="alert" className="mt-1 text-[11px] text-[#D93025] font-medium">
                    {pubErrors.payload}
                  </p>
                )}
              </div>
              <button
                type="submit"
                className="w-full py-2.5 rounded-full bg-[#1A1C20] text-white text-xs font-semibold inline-flex items-center justify-center gap-1.5"
              >
                <Send className="w-3.5 h-3.5" /> Send MQTT
              </button>
            </form>

            <div className="pt-3 border-t border-[#F0F2F6] text-xs text-[#8C92A0] space-y-1">
              <div className="flex justify-between">
                <span>Topics</span>
                <span className="font-semibold text-[#1A1C20] tabular-nums">
                  {state.mqttStatus.topicsSeen.length}
                </span>
              </div>
              <div className="flex justify-between">
                <span>Messages</span>
                <span className="font-semibold text-[#1A1C20] tabular-nums">
                  {state.mqttStatus.messageCount}
                </span>
              </div>
            </div>
          </section>

          <section className="lg:col-span-7 rk-card p-5 space-y-3">
            <h2 className="text-sm font-semibold text-[#1A1C20]">Live Stream</h2>
            {scopedPackets.length === 0 ? (
              <div className="py-12 text-center text-xs text-[#8C92A0]">
                Waiting for {activeCore?.name || 'Core'} telemetry...
              </div>
            ) : (
              <div className="space-y-2 max-h-[420px] overflow-y-auto pr-1">
                {scopedPackets.map((pkt) => (
                  <div
                    key={pkt.id}
                    className="rounded-2xl bg-[#F8F9FC] px-3.5 py-2.5 flex items-center justify-between gap-3"
                  >
                    <div className="min-w-0">
                      <div className="text-xs font-mono font-semibold text-[#1A1C20] truncate">
                        {pkt.topic}
                      </div>
                      <div className="text-[11px] text-[#5A606D] truncate">{pkt.summary}</div>
                    </div>
                    <div className="text-right shrink-0 font-mono">
                      <div className="text-[11px] text-[#1A1C20]">{formatIsoTime(pkt.timestamp)}</div>
                      <div className="text-[10px] text-[#8C92A0]">
                        {extractTraceId(pkt.traceparent)}
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>
        </div>
      )}

      {/* TAB 2: RuangKitCore Logs, Console & SQLite DB Inspector */}
      {subTab === 'core' && (
        <section className="rk-card p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2.5">
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <span
                  className={`w-2.5 h-2.5 rounded-full ${
                    state.coreStatus.status === 'connected' ? 'bg-[#169C57]' : 'bg-[#F98B2B]'
                  }`}
                />
                <h2 className="text-sm font-semibold text-[#1A1C20]">
                  {activeCore?.name || 'RuangKitCore'} · {state.coreStatus.status}
                </h2>
                {state.coreStatus.latencyMs !== undefined && (
                  <span className="text-[11px] font-mono text-[#8C92A0]">
                    {state.coreStatus.latencyMs}ms
                  </span>
                )}
              </div>
              <p className="text-[11px] text-[#8C92A0] font-mono truncate mt-0.5">
                {state.coreStatus.urlDisplay || 'Connect RuangKitCore URL'}
              </p>
            </div>

            <div className="flex items-center gap-2 flex-wrap">
              <div className="inline-flex rounded-full bg-[#F4F6FA] p-0.5">
                {(
                  [
                    { id: 'logs', label: 'Logs' },
                    { id: 'console', label: 'Console' },
                    { id: 'db', label: 'DB' },
                  ] as const
                ).map((pane) => (
                  <button
                    key={pane.id}
                    type="button"
                    onClick={async () => {
                      setCorePane(pane.id);
                      if (pane.id === 'db' && state.activeCoreId && state.coreStatus.status === 'connected') {
                        setDbLoading(true);
                        const data = await onInspectCoreDb(state.activeCoreId, dbTable, 25);
                        if (data) setDbSnapshot(data);
                        setDbLoading(false);
                      }
                    }}
                    className={`px-3 py-1 rounded-full text-[11px] font-semibold transition-colors ${
                      corePane === pane.id ? 'bg-[#1A1C20] text-white' : 'text-[#5A606D]'
                    }`}
                  >
                    {pane.label}
                  </button>
                ))}
              </div>
              {state.coreStatus.status === 'connected' && (
                <>
                  <button
                    type="button"
                    onClick={() => onSyncCore(state.activeCoreId)}
                    className="inline-flex items-center gap-1 px-3 py-1.5 rounded-full bg-[#F4F6FA] text-[#1A1C20] text-xs font-semibold"
                  >
                    <RefreshCw className="w-3.5 h-3.5" /> Sync
                  </button>
                  {corePane === 'logs' && (
                    <button
                      type="button"
                      onClick={() => onClearCoreLogs(state.activeCoreId)}
                      className="inline-flex items-center gap-1 px-3 py-1.5 rounded-full bg-[#F4F6FA] text-[#5A606D] text-xs font-semibold"
                    >
                      <Trash2 className="w-3.5 h-3.5" /> Clear
                    </button>
                  )}
                </>
              )}
              <button
                type="button"
                onClick={() => (activeCore ? onConfigureCore(activeCore.id) : onAddCore())}
                className="px-3.5 py-1.5 rounded-full bg-[#1A1C20] text-white text-xs font-semibold"
              >
                {activeCore ? 'Core Setup' : 'Add Core'}
              </button>
            </div>
          </div>

          {corePane === 'logs' && (
            <>
              <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar">
                {(['all', 'cloud-mqtt', 'mqtt', 'tuya-cloud', 'tuya-local', 'zigbee', 'http', 'system'] as const).map((mod) => (
                  <button
                    key={mod}
                    type="button"
                    onClick={() => setCoreModuleFilter(mod)}
                    className={`px-3 py-1 rounded-full text-[11px] font-semibold whitespace-nowrap ${
                      coreModuleFilter === mod
                        ? 'bg-[#1A1C20] text-white'
                        : 'bg-[#F4F6FA] text-[#7C828E]'
                    }`}
                  >
                    {mod}
                  </button>
                ))}
              </div>

              {scopedLogs.length === 0 ? (
                <div className="py-12 text-center text-xs text-[#8C92A0]">
                  {state.coreStatus.status === 'connected'
                    ? 'No Core logs yet.'
                    : 'Connect RuangKitCore to manage MQTT, Tuya, and Zigbee.'}
                </div>
              ) : (
                <div className="space-y-2 max-h-[420px] overflow-y-auto pr-1">
                  {scopedLogs.map((entry) => (
                    <div
                      key={entry.id}
                      className="rounded-2xl bg-[#F8F9FC] px-3.5 py-2.5 flex items-center justify-between gap-3"
                    >
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <span
                            className={`px-2 py-0.5 rounded-full text-[10px] font-bold uppercase ${
                              entry.level === 'error'
                                ? 'bg-[#FFEBE9] text-[#D93025]'
                                : entry.level === 'warn'
                                ? 'bg-[#FFF3E6] text-[#D97706]'
                                : 'bg-[#E6F8EE] text-[#169C57]'
                            }`}
                          >
                            {entry.level}
                          </span>
                          <span className="px-2 py-0.5 rounded-full bg-white text-[10px] font-mono font-semibold text-[#1A1C20]">
                            {entry.module}
                          </span>
                          {entry.deviceId && (
                            <span className="text-[11px] font-mono text-[#5B86FF] truncate">
                              {entry.deviceId}
                            </span>
                          )}
                        </div>
                        <div className="text-xs text-[#1A1C20] mt-1 break-words">{entry.message}</div>
                      </div>
                      <div className="text-right shrink-0 font-mono">
                        <div className="text-[11px] text-[#1A1C20]">{formatIsoTime(entry.timestamp)}</div>
                        <div className="text-[10px] text-[#8C92A0]">
                          {extractTraceId(entry.traceparent)}
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </>
          )}

          {corePane === 'console' && (
            <div className="space-y-3">
              <div className="flex flex-wrap gap-1.5">
                {['help', 'status', 'db tables', 'logs all all 20', 'tuya scan', 'tuya list', 'z2m list'].map((preset) => (
                  <button
                    key={preset}
                    type="button"
                    disabled={!state.activeCoreId || state.coreStatus.status !== 'connected' || consoleRunning}
                    onClick={async () => {
                      if (!state.activeCoreId) return;
                      setConsoleCmd(preset);
                      setConsoleError('');
                      setConsoleRunning(true);
                      const res = await onRunCoreConsole(state.activeCoreId, preset);
                      setConsoleRunning(false);
                      if (res) setConsoleHistory((prev) => [res, ...prev].slice(0, 12));
                    }}
                    className="px-2.5 py-1 rounded-full bg-[#F4F6FA] text-[11px] font-mono font-semibold text-[#1A1C20] disabled:opacity-40"
                  >
                    {preset}
                  </button>
                ))}
              </div>

              <form
                onSubmit={async (e) => {
                  e.preventDefault();
                  if (!consoleCmd.trim()) {
                    setConsoleError('Command required.');
                    onNotifyError('Invalid console command', 'Command required.');
                    return;
                  }
                  if (!state.activeCoreId) return;
                  setConsoleError('');
                  setConsoleRunning(true);
                  const res = await onRunCoreConsole(state.activeCoreId, consoleCmd.trim());
                  setConsoleRunning(false);
                  if (res) setConsoleHistory((prev) => [res, ...prev].slice(0, 12));
                }}
                className="flex flex-col sm:flex-row gap-2"
                noValidate
              >
                <div className="flex-1 min-w-0">
                  <input
                    type="text"
                    value={consoleCmd}
                    onChange={(e) => setConsoleCmd(e.target.value)}
                    aria-invalid={Boolean(consoleError)}
                    placeholder="help | status | db tables | db read core_logs 20"
                    className={`w-full px-3.5 py-2 rounded-xl bg-[#F8F9FC] border text-xs font-mono ${
                      consoleError ? 'border-[#D93025]' : 'border-[#E3E7F0]'
                    }`}
                  />
                  {consoleError && (
                    <p role="alert" className="mt-1 text-[11px] text-[#D93025] font-medium">
                      {consoleError}
                    </p>
                  )}
                </div>
                <button
                  type="submit"
                  disabled={!state.activeCoreId || state.coreStatus.status !== 'connected' || consoleRunning}
                  className="px-4 py-2 rounded-xl bg-[#1A1C20] text-white text-xs font-semibold disabled:opacity-40 shrink-0"
                >
                  {consoleRunning ? '...' : 'Run'}
                </button>
              </form>

              <div className="rounded-2xl bg-[#14171D] text-[#E6EAF2] p-4 font-mono text-xs max-h-[380px] overflow-y-auto space-y-3">
                {consoleHistory.length === 0 ? (
                  <div className="text-[#8C95A6]">
                    {!activeCore?.urlSet
                      ? 'Direct HTTP Core URL is required for remote terminal access (commands & telemetry still run via Cloud MQTT).'
                      : state.coreStatus.status === 'connected'
                      ? 'Ready. Run help, status, db tables, tuya scan, or z2m list.'
                      : 'Connect RuangKitCore first.'}
                  </div>
                ) : (
                  consoleHistory.map((item, idx) => (
                    <div key={`${item.timestamp}-${idx}`} className="space-y-1 border-b border-white/10 pb-2.5 last:border-b-0 last:pb-0">
                      <div className="flex items-center justify-between gap-2 text-[11px] text-[#8C95A6]">
                        <span className="text-[#7AA2FF] min-w-0 truncate">$ {item.command}</span>
                        <span className="shrink-0">{item.traceId}</span>
                      </div>
                      <pre className="whitespace-pre-wrap break-words text-[11px] leading-relaxed">
                        {item.output}
                      </pre>
                    </div>
                  ))
                )}
              </div>
            </div>
          )}

          {corePane === 'db' && (
            <div className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-1.5">
                  {dbSnapshot?.tables.length ? (
                    dbSnapshot.tables.map((tbl) => (
                      <button
                        key={tbl.name}
                        type="button"
                        disabled={!state.activeCoreId || state.coreStatus.status !== 'connected' || dbLoading}
                        onClick={async () => {
                          if (!state.activeCoreId) return;
                          setDbTable(tbl.name);
                          setDbLoading(true);
                          const data = await onInspectCoreDb(state.activeCoreId, tbl.name, 25);
                          if (data) setDbSnapshot(data);
                          setDbLoading(false);
                        }}
                        className={`px-3 py-1 rounded-full text-[11px] font-mono font-semibold disabled:opacity-40 ${
                          dbTable === tbl.name ? 'bg-[#1A1C20] text-white' : 'bg-[#F4F6FA] text-[#5A606D]'
                        }`}
                      >
                        {tbl.name} ({tbl.rowCount})
                      </button>
                    ))
                  ) : (
                    <span className="text-[11px] text-[#8C92A0]">
                      Load live Core SQLite schema with Refresh.
                    </span>
                  )}
                </div>

                <button
                  type="button"
                  disabled={!state.activeCoreId || state.coreStatus.status !== 'connected' || dbLoading}
                  onClick={async () => {
                    if (!state.activeCoreId) return;
                    setDbLoading(true);
                    const data = await onInspectCoreDb(state.activeCoreId, dbTable, 25);
                    if (data) setDbSnapshot(data);
                    setDbLoading(false);
                  }}
                  className="inline-flex items-center gap-1 px-3 py-1.5 rounded-full bg-[#F4F6FA] text-xs font-semibold text-[#1A1C20] disabled:opacity-40"
                >
                  <Database className="w-3.5 h-3.5" /> {dbLoading ? '...' : 'Refresh'}
                </button>
              </div>

              {dbSnapshot ? (
                <div className="space-y-2">
                  <div className="text-[11px] font-mono text-[#8C92A0]">
                    {dbSnapshot.dbPath} · {(dbSnapshot.sizeBytes / 1024).toFixed(1)} KB · {dbSnapshot.rows.length} row(s)
                  </div>
                  <pre className="rounded-2xl bg-[#14171D] text-[#E6EAF2] p-4 font-mono text-[11px] leading-relaxed max-h-[360px] overflow-auto">
                    {JSON.stringify(dbSnapshot.rows, null, 2)}
                  </pre>
                </div>
              ) : (
                <div className="py-10 text-center text-xs text-[#8C92A0]">
                  {!activeCore?.urlSet
                    ? 'Direct HTTP Core URL required to inspect remote SQLite tables.'
                    : state.coreStatus.status === 'connected'
                    ? 'Select a table to inspect sanitized SQLite rows.'
                    : 'Connect RuangKitCore first.'}
                </div>
              )}
            </div>
          )}
        </section>
      )}

      {/* TAB 3: Nodes & Virtual Pins */}
      {subTab === 'nodes' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
          <div className="lg:col-span-4 space-y-2.5">
            {scopedMcus.length === 0 ? (
              <div className="rk-card p-6 text-xs text-[#8C92A0]">No active nodes yet.</div>
            ) : (
              scopedMcus.map((mcu) => (
                <button
                  key={mcu.id}
                  type="button"
                  onClick={() => setSelectedMcuId(mcu.id)}
                  className={`w-full rk-card p-4 text-left transition-all ${
                    selectedMcu?.id === mcu.id ? 'ring-2 ring-[#1A1C20]' : ''
                  }`}
                >
                  <div className="flex items-center justify-between">
                    <span className="text-sm font-semibold text-[#1A1C20]">{mcu.name}</span>
                    <span className="text-[11px] font-semibold text-[#169C57]">
                      {mcu.pins.length} pins
                    </span>
                  </div>
                  <div className="text-[11px] text-[#8C92A0] font-mono truncate mt-0.5">
                    {mcu.mqttTopic || mcu.boardModel}
                  </div>
                </button>
              ))
            )}
          </div>

          <div className="lg:col-span-8">
            {selectedMcu ? (
              <div className="rk-card p-5 space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="min-w-0">
                    <h2 className="text-base font-semibold text-[#1A1C20] truncate">{selectedMcu.name}</h2>
                    <div className="text-xs text-[#8C92A0] font-mono truncate">{selectedMcu.mqttTopic}</div>
                  </div>
                  <span className="px-3 py-1 rounded-full bg-[#E6F8EE] text-[#169C57] text-xs font-semibold shrink-0">
                    {selectedMcu.firmware}
                  </span>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  {selectedMcu.pins.map((pin) => (
                    <div key={pin.pin} className="rounded-2xl bg-[#F8F9FC] p-3.5 flex items-center justify-between gap-2">
                      <div className="min-w-0">
                        <div className="text-xs font-semibold text-[#1A1C20] truncate">
                          {pin.pin} · {pin.label}
                        </div>
                        <div className="text-sm font-bold text-[#1A1C20] tabular-nums mt-0.5">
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
                          onChange={() => onUpdateVirtualPin(selectedMcu.id, pin.pin, !pin.value)}
                          ariaLabel={`Toggle ${pin.label}`}
                          size="sm"
                        />
                      )}
                    </div>
                  ))}
                </div>
              </div>
            ) : (
              <div className="rk-card p-10 text-center text-xs text-[#8C92A0]">
                Select a node.
              </div>
            )}
          </div>
        </div>
      )}

      {/* TAB 4: Spatial Floorplan Map */}
      {subTab === 'map' && (
        <section className="rk-card overflow-hidden">
          <div className="relative w-full aspect-[4/3] sm:aspect-[16/10] min-h-[300px] max-h-[460px] bg-[#F2F4F8] overflow-hidden">
            <svg
              viewBox="0 0 1000 560"
              preserveAspectRatio="none"
              className="absolute inset-0 w-full h-full pointer-events-none"
              aria-hidden="true"
            >
              <rect width="1000" height="560" fill="#F2F4F8" />
              <rect x="40" y="40" width="920" height="480" rx="28" fill="#FFFFFF" stroke="#DFE4EE" strokeWidth="3" />
              <line x1="40" y1="280" x2="960" y2="280" stroke="#F0F2F7" strokeWidth="2" strokeDasharray="8 8" />
              <line x1="500" y1="40" x2="500" y2="520" stroke="#F0F2F7" strokeWidth="2" strokeDasharray="8 8" />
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
                    <span className="px-2.5 py-1 rounded-full bg-[#F4F6FA] border border-[#E3E7F0] text-[10px] font-bold uppercase tracking-wider text-[#7C828E]">
                      {room.name}
                    </span>
                  </div>
                );
              })}

              {state.rooms.length === 0 && scopedMcus.length === 0 && state.members.length === 0 && (
                <div className="absolute inset-0 flex items-center justify-center text-xs text-[#8C92A0]">
                  No rooms or hardware nodes configured yet.
                </div>
              )}

              {scopedMcus.map((mcu) => (
                <button
                  key={mcu.id}
                  type="button"
                  onClick={() => setSelectedMapEntity(mcu.id)}
                  style={{ left: `${mcu.mapX}%`, top: `${mcu.mapY}%` }}
                  className="absolute -translate-x-1/2 -translate-y-1/2 flex flex-col items-center"
                >
                  <div
                    className={`w-8 h-8 sm:w-10 sm:h-10 rounded-full bg-white shadow-md border-2 flex items-center justify-center ${
                      selectedMapEntity === mcu.id ? 'border-[#5B86FF]' : 'border-[#1A1C20]'
                    }`}
                  >
                    <Cpu className="w-4 h-4 text-[#1A1C20]" />
                  </div>
                  <span className="mt-1 bg-white/95 px-2 py-0.5 rounded-full text-[10px] font-semibold text-[#1A1C20] whitespace-nowrap">
                    {mcu.name}
                  </span>
                </button>
              ))}

              {state.members.map((member) => (
                <button
                  key={member.id}
                  type="button"
                  onClick={() => setSelectedMapEntity(member.id)}
                  style={{ left: `${member.mapX}%`, top: `${member.mapY}%` }}
                  className="absolute -translate-x-1/2 -translate-y-1/2 flex flex-col items-center"
                >
                  <div className="p-0.5 rounded-full bg-white shadow-md border-2 border-[#1A1C20]">
                    <AvatarIllustration variant={member.avatarVariant} size={24} />
                  </div>
                  <span className="mt-1 bg-[#1A1C20] text-white px-2 py-0.5 rounded-full text-[9px] font-semibold whitespace-nowrap">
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
