import React, { useEffect, useRef, useState } from 'react';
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
import { useHardwareHub } from './hardwareHub/useHardwareHub';
import type { HardwareHubViewProps } from './hardwareHub/types';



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
  const hub = useHardwareHub({
    state,
    onInspectCoreDb,
    onRunCoreConsole,
    onPublishMqtt,
    onNotifyError,
  });

  return (
    <div className="space-y-5 pb-24 md:pb-6 rk-animate-in">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-[22px] font-semibold text-[#142217] dark:text-[#EEF4EF] tracking-[-0.015em]">
            Hardware Hub
          </h1>
          <p className="text-xs text-[#6B7A6E] dark:text-[#96A69B] font-mono">
            {hub.activeCore ? `${hub.activeCore.name} · ${state.coreStatus.status}` : 'No Core'} · Cloud MQTT{' '}
            {state.cloudMqtt?.status || 'unconfigured'}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => (hub.activeCore ? onConfigureCore(hub.activeCore.id) : onAddCore())}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-full bg-white dark:bg-[#161E1A] text-xs font-semibold text-[#142217] dark:text-[#EEF4EF] border border-[#DCE5DD]/70 dark:border-[#2A362F] hover:border-[#559129]/40 transition-colors"
          >
            <span
              className={`w-2 h-2 rounded-full ${
                !hub.activeCore
                  ? 'bg-[#A6B3A8]'
                  : state.coreStatus.status === 'connected'
                  ? 'bg-[#559129]'
                  : 'bg-[#D9482B]'
              }`}
            />
            <HardDrive className="w-3.5 h-3.5" /> {hub.activeCore ? 'Core' : 'Add Core'}
          </button>
          <button
            type="button"
            onClick={onConfigureMqtt}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-full bg-white dark:bg-[#161E1A] text-xs font-semibold text-[#142217] dark:text-[#EEF4EF] border border-[#DCE5DD]/70 dark:border-[#2A362F] hover:border-[#559129]/40 transition-colors"
          >
            <Server className="w-3.5 h-3.5" /> Cloud Broker
          </button>
          {hub.activeCore && (
            <button
              type="button"
              onClick={() => onSyncCore(hub.activeCore.id)}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-full bg-white dark:bg-[#161E1A] text-xs font-semibold text-[#142217] dark:text-[#EEF4EF] border border-[#DCE5DD]/70 dark:border-[#2A362F] hover:border-[#559129]/40 transition-colors"
            >
              <RefreshCw className="w-3.5 h-3.5" /> Sync Core
            </button>
          )}
          <button
            type="button"
            onClick={onOpenAddWidget}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-full bg-white dark:bg-[#161E1A] text-xs font-semibold text-[#142217] dark:text-[#EEF4EF] border border-[#DCE5DD]/70 dark:border-[#2A362F] hover:border-[#559129]/40 transition-colors"
          >
            <Plus className="w-3.5 h-3.5" /> Pin
          </button>
          <button
            type="button"
            onClick={onOpenProvision}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-full bg-[#A3E635] hover:bg-[#94D82D] text-[#14260D] text-xs font-semibold transition-colors"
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
                  ? 'bg-[#559129] text-white'
                  : 'bg-white dark:bg-[#161E1A] text-[#5B6B5E] dark:text-[#96A69B] hover:text-[#142217] dark:hover:text-[#EEF4EF] border border-[#DCE5DD]/60 dark:border-[#2A362F]'
              }`}
            >
              <span
                className={`w-2 h-2 rounded-full ${
                  core.status === 'connected' ? 'bg-[#A3E635]' : 'bg-[#D9482B]'
                }`}
              />
              <span>{core.name}</span>
              <span className={`text-[10px] font-mono ${isActive ? 'text-white/80' : 'text-[#6B7A6E] dark:text-[#96A69B]'}`}>
                {core.deviceCount}
              </span>
            </button>
          );
        })}
        <button
          type="button"
          onClick={onAddCore}
          className="inline-flex items-center gap-1 px-3 py-1.5 rounded-full bg-[#E9F4DF] dark:bg-[#1E2E1E] text-[#457A20] dark:text-[#8CE63C] text-xs font-semibold whitespace-nowrap shrink-0 hover:bg-[#DCECCB] dark:hover:bg-[#243824] transition-colors"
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
          const active = hub.subTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => hub.setSubTab(tab.id)}
              className={`inline-flex items-center gap-1.5 px-4 py-2 rounded-full text-xs font-semibold transition-colors whitespace-nowrap ${
                active
                  ? 'bg-[#559129] text-white'
                  : 'bg-white dark:bg-[#161E1A] text-[#5B6B5E] dark:text-[#96A69B] hover:text-[#142217] dark:hover:text-[#EEF4EF] border border-[#DCE5DD]/60 dark:border-[#2A362F]'
              }`}
            >
              <Icon className="w-3.5 h-3.5" />
              {tab.label}
            </button>
          );
        })}
      </div>

      {/* TAB 1: Live MQTT Stream & Command Publisher */}
      {hub.subTab === 'stream' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
          <section className="lg:col-span-5 rk-card p-5 space-y-4">
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-semibold text-[#142217] dark:text-[#EEF4EF]">Publish</h2>
              <button
                type="button"
                onClick={() => onStartPermitJoin(state.activeCoreId)}
                className="text-xs font-semibold text-[#559129] dark:text-[#8CE63C] hover:underline"
              >
                Zigbee Join
              </button>
            </div>

            <form onSubmit={hub.handlePublish} className="space-y-3" noValidate>
              <div>
                <label htmlFor="pub-topic" className="block text-[11px] font-semibold text-[#6B7A6E] dark:text-[#96A69B] mb-1">
                  Topic
                </label>
                <input
                  id="pub-topic"
                  type="text"
                  aria-invalid={Boolean(hub.pubErrors.topic)}
                  value={hub.pubTopic}
                  onChange={(e) => hub.setPubTopic(e.target.value)}
                  placeholder="topic/set"
                  className={`w-full px-3 py-2 rounded-xl bg-[#F4F7F4] dark:bg-[#1E2822] text-[#142217] dark:text-[#EEF4EF] placeholder:text-[#8D9C90] border text-xs font-mono focus:outline-none focus:border-[#559129] ${
                    hub.pubErrors.topic ? 'border-[#D9482B]' : 'border-[#DCE5DD] dark:border-[#2A362F]'
                  }`}
                />
                {hub.pubErrors.topic && (
                  <p role="alert" className="mt-1 text-[11px] text-[#D9482B] font-medium">
                    {hub.pubErrors.topic}
                  </p>
                )}
              </div>
              <div>
                <label htmlFor="pub-payload" className="block text-[11px] font-semibold text-[#6B7A6E] dark:text-[#96A69B] mb-1">
                  JSON
                </label>
                <textarea
                  id="pub-payload"
                  rows={3}
                  aria-invalid={Boolean(hub.pubErrors.payload)}
                  value={hub.pubPayload}
                  onChange={(e) => hub.setPubPayload(e.target.value)}
                  placeholder='{"state": true}'
                  className={`w-full px-3 py-2 rounded-xl bg-[#F4F7F4] dark:bg-[#1E2822] text-[#142217] dark:text-[#EEF4EF] placeholder:text-[#8D9C90] border text-xs font-mono focus:outline-none focus:border-[#559129] ${
                    hub.pubErrors.payload ? 'border-[#D9482B]' : 'border-[#DCE5DD] dark:border-[#2A362F]'
                  }`}
                />
                {hub.pubErrors.payload && (
                  <p role="alert" className="mt-1 text-[11px] text-[#D9482B] font-medium">
                    {hub.pubErrors.payload}
                  </p>
                )}
              </div>
              <button
                type="submit"
                className="w-full py-2.5 rounded-full bg-[#559129] hover:bg-[#487D22] text-white text-xs font-semibold inline-flex items-center justify-center gap-1.5 transition-colors"
              >
                <Send className="w-3.5 h-3.5" /> Send MQTT
              </button>
            </form>

            <div className="pt-3 border-t border-[#E6ECE7] dark:border-[#243029] text-xs text-[#6B7A6E] dark:text-[#96A69B] space-y-1">
              <div className="flex justify-between">
                <span>Topics</span>
                <span className="font-semibold text-[#142217] dark:text-[#EEF4EF] tabular-nums">
                  {state.mqttStatus.topicsSeen.length}
                </span>
              </div>
              <div className="flex justify-between">
                <span>Messages</span>
                <span className="font-semibold text-[#142217] dark:text-[#EEF4EF] tabular-nums">
                  {state.mqttStatus.messageCount}
                </span>
              </div>
            </div>
          </section>

          <section className="lg:col-span-7 rk-card p-5 space-y-3">
            <h2 className="text-sm font-semibold text-[#142217] dark:text-[#EEF4EF]">Live Stream</h2>
            {hub.scopedPackets.length === 0 ? (
              <div className="py-12 text-center text-xs text-[#6B7A6E] dark:text-[#96A69B]">
                Waiting for {hub.activeCore?.name || 'Core'} telemetry...
              </div>
            ) : (
              <div className="space-y-2 max-h-[420px] overflow-y-auto pr-1">
                {hub.scopedPackets.map((pkt) => (
                  <div
                    key={pkt.id}
                    className="rounded-2xl bg-[#F4F7F4] dark:bg-[#1E2822] px-3.5 py-2.5 flex items-center justify-between gap-3"
                  >
                    <div className="min-w-0">
                      <div className="text-xs font-mono font-semibold text-[#142217] dark:text-[#EEF4EF] truncate">
                        {pkt.topic}
                      </div>
                      <div className="text-[11px] text-[#5B6B5E] dark:text-[#96A69B] truncate">{pkt.summary}</div>
                    </div>
                    <div className="text-right shrink-0 font-mono">
                      <div className="text-[11px] text-[#142217] dark:text-[#EEF4EF]">{formatIsoTime(pkt.timestamp)}</div>
                      <div className="text-[10px] text-[#6B7A6E] dark:text-[#96A69B]">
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
      {hub.subTab === 'core' && (
        <section className="rk-card p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2.5">
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <span
                  className={`w-2.5 h-2.5 rounded-full ${
                    state.coreStatus.status === 'connected' ? 'bg-[#559129]' : 'bg-[#D9482B]'
                  }`}
                />
                <h2 className="text-sm font-semibold text-[#142217] dark:text-[#EEF4EF]">
                  {hub.activeCore?.name || 'RuangKitCore'} · {state.coreStatus.status}
                </h2>
                {state.coreStatus.latencyMs !== undefined && (
                  <span className="text-[11px] font-mono text-[#6B7A6E] dark:text-[#96A69B]">
                    {state.coreStatus.latencyMs}ms
                  </span>
                )}
              </div>
              <p className="text-[11px] text-[#6B7A6E] dark:text-[#96A69B] font-mono truncate mt-0.5">
                {state.coreStatus.urlDisplay || 'Connect RuangKitCore URL'}
              </p>
            </div>

            <div className="flex items-center gap-2 flex-wrap">
              <div className="inline-flex rounded-full bg-[#EFF4F0] dark:bg-[#232F28] p-0.5">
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
                      hub.setCorePane(pane.id);
                      if (pane.id === 'db' && state.activeCoreId && state.coreStatus.status === 'connected') {
                        await hub.inspectDb(hub.dbTable);
                      }
                    }}
                    className={`px-3 py-1 rounded-full text-[11px] font-semibold transition-colors ${
                      hub.corePane === pane.id
                        ? 'bg-[#559129] text-white'
                        : 'text-[#5B6B5E] dark:text-[#96A69B] hover:text-[#142217] dark:hover:text-[#EEF4EF]'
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
                    className="inline-flex items-center gap-1 px-3 py-1.5 rounded-full bg-[#EFF4F0] dark:bg-[#232F28] text-[#142217] dark:text-[#EEF4EF] text-xs font-semibold hover:bg-[#E1EBE3] dark:hover:bg-[#2A3830] transition-colors"
                  >
                    <RefreshCw className="w-3.5 h-3.5" /> Sync
                  </button>
                  {hub.corePane === 'logs' && (
                    <button
                      type="button"
                      onClick={() => onClearCoreLogs(state.activeCoreId)}
                      className="inline-flex items-center gap-1 px-3 py-1.5 rounded-full bg-[#EFF4F0] dark:bg-[#232F28] text-[#5B6B5E] dark:text-[#96A69B] text-xs font-semibold hover:text-[#142217] dark:hover:text-[#EEF4EF] transition-colors"
                    >
                      <Trash2 className="w-3.5 h-3.5" /> Clear
                    </button>
                  )}
                </>
              )}
              <button
                type="button"
                onClick={() => (hub.activeCore ? onConfigureCore(hub.activeCore.id) : onAddCore())}
                className="px-3.5 py-1.5 rounded-full bg-[#559129] hover:bg-[#487D22] text-white text-xs font-semibold transition-colors"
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
                    onClick={() => hub.setCoreModuleFilter(mod)}
                    className={`px-3 py-1 rounded-full text-[11px] font-semibold whitespace-nowrap transition-colors ${
                      hub.coreModuleFilter === mod
                        ? 'bg-[#559129] text-white'
                        : 'bg-[#EFF4F0] dark:bg-[#232F28] text-[#5B6B5E] dark:text-[#96A69B]'
                    }`}
                  >
                    {mod}
                  </button>
                ))}
              </div>

              {hub.scopedLogs.length === 0 ? (
                <div className="py-12 text-center text-xs text-[#6B7A6E] dark:text-[#96A69B]">
                  {state.coreStatus.status === 'connected'
                    ? 'No Core logs yet.'
                    : 'Connect RuangKitCore to manage MQTT, Tuya, and Zigbee.'}
                </div>
              ) : (
                <div className="space-y-2 max-h-[420px] overflow-y-auto pr-1">
                  {hub.scopedLogs.map((entry) => (
                    <div
                      key={entry.id}
                      className="rounded-2xl bg-[#F4F7F4] dark:bg-[#1E2822] px-3.5 py-2.5 flex items-center justify-between gap-3"
                    >
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <span
                            className={`px-2 py-0.5 rounded-full text-[10px] font-bold uppercase ${
                              entry.level === 'error'
                                ? 'bg-[#FCECE8] dark:bg-[#3A1D18] text-[#D9482B] dark:text-[#FF8D78]'
                                : entry.level === 'warn'
                                ? 'bg-[#FFF3E6] dark:bg-[#352616] text-[#C86416] dark:text-[#FFB37B]'
                                : 'bg-[#E9F4DF] dark:bg-[#1E2E1E] text-[#457A20] dark:text-[#8CE63C]'
                            }`}
                          >
                            {entry.level}
                          </span>
                          <span className="px-2 py-0.5 rounded-full bg-white dark:bg-[#161E1A] text-[10px] font-mono font-semibold text-[#142217] dark:text-[#EEF4EF]">
                            {entry.module}
                          </span>
                          {entry.deviceId && (
                            <span className="text-[11px] font-mono text-[#559129] dark:text-[#8CE63C] truncate">
                              {entry.deviceId}
                            </span>
                          )}
                        </div>
                        <div className="text-xs text-[#142217] dark:text-[#EEF4EF] mt-1 break-words">{entry.message}</div>
                      </div>
                      <div className="text-right shrink-0 font-mono">
                        <div className="text-[11px] text-[#142217] dark:text-[#EEF4EF]">{formatIsoTime(entry.timestamp)}</div>
                        <div className="text-[10px] text-[#6B7A6E] dark:text-[#96A69B]">
                          {extractTraceId(entry.traceparent)}
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </>
          )}

          {hub.corePane === 'console' && (
            <div className="space-y-3">
              <div className="flex flex-wrap gap-1.5">
                {['help', 'status', 'db tables', 'logs all all 20', 'tuya scan', 'tuya list', 'z2m list'].map((preset) => (
                  <button
                    key={preset}
                    type="button"
                    disabled={!state.activeCoreId || state.coreStatus.status !== 'connected' || hub.consoleRunning}
                    onClick={async () => {
                      hub.setConsoleCmd(preset);
                      await hub.runConsole(preset);
                    }}
                    className="px-2.5 py-1 rounded-full bg-[#EFF4F0] dark:bg-[#232F28] text-[11px] font-mono font-semibold text-[#142217] dark:text-[#EEF4EF] hover:bg-[#E1EBE3] dark:hover:bg-[#2A3830] disabled:opacity-40 transition-colors"
                  >
                    {preset}
                  </button>
                ))}
              </div>

              <form
                onSubmit={async (e) => {
                  e.preventDefault();
                  if (!hub.consoleCmd.trim()) {
                    hub.setConsoleError('Command required.');
                    onNotifyError('Invalid console command', 'Command required.');
                    return;
                  }
                  await hub.runConsole(hub.consoleCmd.trim());
                }}
                className="flex flex-col sm:flex-row gap-2"
                noValidate
              >
                <div className="flex-1 min-w-0">
                  <input
                    type="text"
                    value={hub.consoleCmd}
                    onChange={(e) => hub.setConsoleCmd(e.target.value)}
                    aria-invalid={Boolean(hub.consoleError)}
                    placeholder="help | status | db tables | db read core_logs 20"
                    className={`w-full px-3.5 py-2 rounded-xl bg-[#F4F7F4] dark:bg-[#1E2822] text-[#142217] dark:text-[#EEF4EF] placeholder:text-[#8D9C90] border text-xs font-mono focus:outline-none focus:border-[#559129] ${
                      hub.consoleError ? 'border-[#D9482B]' : 'border-[#DCE5DD] dark:border-[#2A362F]'
                    }`}
                  />
                  {hub.consoleError && (
                    <p role="alert" className="mt-1 text-[11px] text-[#D9482B] font-medium">
                      {hub.consoleError}
                    </p>
                  )}
                </div>
                <button
                  type="submit"
                  disabled={!state.activeCoreId || state.coreStatus.status !== 'connected' || hub.consoleRunning}
                  className="px-4 py-2 rounded-xl bg-[#559129] hover:bg-[#487D22] text-white text-xs font-semibold disabled:opacity-40 shrink-0 transition-colors"
                >
                  {hub.consoleRunning ? '...' : 'Run'}
                </button>
              </form>

              <div className="rounded-2xl bg-[#101813] text-[#E6EFE8] p-4 font-mono text-xs max-h-[380px] overflow-y-auto space-y-3 border border-[#24322A]">
                {hub.consoleHistory.length === 0 ? (
                  <div className="text-[#889B8E]">
                    {!hub.activeCore?.urlSet
                      ? 'Direct HTTP Core URL is required for remote terminal access (commands & telemetry still run via Cloud MQTT).'
                      : state.coreStatus.status === 'connected'
                      ? 'Ready. Run help, status, db tables, tuya scan, or z2m list.'
                      : 'Connect RuangKitCore first.'}
                  </div>
                ) : (
                  hub.consoleHistory.map((item) => (
                    <div key={item.traceId} className="space-y-1 border-b border-white/10 pb-2.5 last:border-b-0 last:pb-0">
                      <div className="flex items-center justify-between gap-2 text-[11px] text-[#889B8E]">
                        <span className="text-[#A3E635] min-w-0 truncate">$ {item.command}</span>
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

          {hub.corePane === 'db' && (
            <div className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-1.5">
                  {hub.dbSnapshot?.tables.length ? (
                    hub.dbSnapshot.tables.map((tbl) => (
                      <button
                        key={tbl.name}
                        type="button"
                        disabled={!state.activeCoreId || state.coreStatus.status !== 'connected' || hub.dbLoading}
                        onClick={async () => {
                          hub.setDbTable(tbl.name);
                          await hub.inspectDb(tbl.name);
                        }}
                        className={`px-3 py-1 rounded-full text-[11px] font-mono font-semibold disabled:opacity-40 transition-colors ${
                          hub.dbTable === tbl.name
                            ? 'bg-[#559129] text-white'
                            : 'bg-[#EFF4F0] dark:bg-[#232F28] text-[#5B6B5E] dark:text-[#96A69B]'
                        }`}
                      >
                        {tbl.name} ({tbl.rowCount})
                      </button>
                    ))
                  ) : (
                    <span className="text-[11px] text-[#6B7A6E] dark:text-[#96A69B]">
                      Load live Core SQLite schema with Refresh.
                    </span>
                  )}
                </div>

                <button
                  type="button"
                  disabled={!state.activeCoreId || state.coreStatus.status !== 'connected' || hub.dbLoading}
                  onClick={() => void hub.inspectDb(hub.dbTable)}
                  className="inline-flex items-center gap-1 px-3 py-1.5 rounded-full bg-[#EFF4F0] dark:bg-[#232F28] text-xs font-semibold text-[#142217] dark:text-[#EEF4EF] disabled:opacity-40 transition-colors"
                >
                  <Database className="w-3.5 h-3.5" /> {hub.dbLoading ? '...' : 'Refresh'}
                </button>
              </div>

              {hub.dbSnapshot ? (
                <div className="space-y-2">
                  <div className="text-[11px] font-mono text-[#6B7A6E] dark:text-[#96A69B]">
                    {hub.dbSnapshot.dbPath} · {(hub.dbSnapshot.sizeBytes / 1024).toFixed(1)} KB · {hub.dbSnapshot.rows.length} row(s)
                  </div>
                  <pre className="rounded-2xl bg-[#101813] text-[#E6EFE8] p-4 font-mono text-[11px] leading-relaxed max-h-[360px] overflow-auto border border-[#24322A]">
                    {JSON.stringify(hub.dbSnapshot.rows, null, 2)}
                  </pre>
                </div>
              ) : (
                <div className="py-10 text-center text-xs text-[#6B7A6E] dark:text-[#96A69B]">
                  {!hub.activeCore?.urlSet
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
      {hub.subTab === 'nodes' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
          <div className="lg:col-span-4 space-y-2.5">
            {hub.scopedMcus.length === 0 ? (
              <div className="rk-card p-6 text-xs text-[#6B7A6E] dark:text-[#96A69B]">No active nodes yet.</div>
            ) : (
              hub.scopedMcus.map((mcu) => (
                <button
                  key={mcu.id}
                  type="button"
                  onClick={() => hub.setSelectedMcuId(mcu.id)}
                  className={`w-full rk-card p-4 text-left transition-all ${
                    hub.selectedMcu?.id === mcu.id ? 'ring-2 ring-[#559129]' : ''
                  }`}
                >
                  <div className="flex items-center justify-between">
                    <span className="text-sm font-semibold text-[#142217] dark:text-[#EEF4EF]">{mcu.name}</span>
                    <span className="text-[11px] font-semibold text-[#559129] dark:text-[#8CE63C]">
                      {mcu.pins.length} pins
                    </span>
                  </div>
                  <div className="text-[11px] text-[#6B7A6E] dark:text-[#96A69B] font-mono truncate mt-0.5">
                    {mcu.mqttTopic || mcu.boardModel}
                  </div>
                </button>
              ))
            )}
          </div>

          <div className="lg:col-span-8">
            {hub.selectedMcu ? (
              <div className="rk-card p-5 space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="min-w-0">
                    <h2 className="text-base font-semibold text-[#142217] dark:text-[#EEF4EF] truncate">{hub.selectedMcu.name}</h2>
                    <div className="text-xs text-[#6B7A6E] dark:text-[#96A69B] font-mono truncate">{hub.selectedMcu.mqttTopic}</div>
                  </div>
                  <span className="px-3 py-1 rounded-full bg-[#E9F4DF] dark:bg-[#1E2E1E] text-[#457A20] dark:text-[#8CE63C] text-xs font-semibold shrink-0">
                    {hub.selectedMcu.firmware}
                  </span>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  {hub.selectedMcu.pins.map((pin) => (
                    <div key={pin.pin} className="rounded-2xl bg-[#F4F7F4] dark:bg-[#1E2822] p-3.5 flex items-center justify-between gap-2">
                      <div className="min-w-0">
                        <div className="text-xs font-semibold text-[#142217] dark:text-[#EEF4EF] truncate">
                          {pin.pin} · {pin.label}
                        </div>
                        <div className="text-sm font-bold text-[#142217] dark:text-[#EEF4EF] tabular-nums mt-0.5">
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
              <div className="rk-card p-10 text-center text-xs text-[#6B7A6E] dark:text-[#96A69B]">
                Select a node.
              </div>
            )}
          </div>
        </div>
      )}

      {/* TAB 4: Spatial Floorplan Map */}
      {hub.subTab === 'map' && (
        <section className="rk-card overflow-hidden">
          <div className="relative w-full aspect-[4/3] sm:aspect-[16/10] min-h-[300px] max-h-[460px] bg-[#E8F0EA] dark:bg-[#111814] overflow-hidden">
            <svg
              viewBox="0 0 1000 560"
              preserveAspectRatio="none"
              className="absolute inset-0 w-full h-full pointer-events-none"
              aria-hidden="true"
            >
              <rect width="1000" height="560" className="fill-[#E8F0EA] dark:fill-[#111814]" />
              <rect
                x="40"
                y="40"
                width="920"
                height="480"
                rx="28"
                strokeWidth="3"
                className="fill-white dark:fill-[#161E1A] stroke-[#DCE5DD] dark:stroke-[#2A362F]"
              />
              <line
                x1="40"
                y1="280"
                x2="960"
                y2="280"
                strokeWidth="2"
                strokeDasharray="8 8"
                className="stroke-[#E6ECE7] dark:stroke-[#243029]"
              />
              <line
                x1="500"
                y1="40"
                x2="500"
                y2="520"
                strokeWidth="2"
                strokeDasharray="8 8"
                className="stroke-[#E6ECE7] dark:stroke-[#243029]"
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
                    <span className="px-2.5 py-1 rounded-full bg-[#EFF4F0] dark:bg-[#232F28] border border-[#DCE5DD] dark:border-[#2A362F] text-[10px] font-bold uppercase tracking-wider text-[#5B6B5E] dark:text-[#96A69B]">
                      {room.name}
                    </span>
                  </div>
                );
              })}

              {state.rooms.length === 0 && hub.scopedMcus.length === 0 && state.members.length === 0 && (
                <div className="absolute inset-0 flex items-center justify-center text-xs text-[#6B7A6E] dark:text-[#96A69B]">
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
                    className={`w-8 h-8 sm:w-10 sm:h-10 rounded-full bg-white dark:bg-[#1E2822] shadow-md border-2 flex items-center justify-center ${
                      hub.selectedMapEntity === mcu.id ? 'border-[#559129]' : 'border-[#142217] dark:border-[#8CE63C]'
                    }`}
                  >
                    <Cpu className="w-4 h-4 text-[#142217] dark:text-[#EEF4EF]" />
                  </div>
                  <span className="mt-1 bg-white/95 dark:bg-[#161E1A]/95 px-2 py-0.5 rounded-full text-[10px] font-semibold text-[#142217] dark:text-[#EEF4EF] whitespace-nowrap">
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
                  <div className="p-0.5 rounded-full bg-white dark:bg-[#1E2822] shadow-md border-2 border-[#559129]">
                    <AvatarIllustration variant={member.avatarVariant} size={24} />
                  </div>
                  <span className="mt-1 bg-[#559129] text-white px-2 py-0.5 rounded-full text-[9px] font-semibold whitespace-nowrap">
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
