import React from 'react';
import {
  Activity,
  Cpu,
  ExternalLink,
  Plus,
  Radio,
  RefreshCw,
  Settings,
  Wifi,
} from 'lucide-react';
import type { AppState, CoreNode } from '@ruangkit/contracts';

interface HardwareOverviewPaneProps {
  state: AppState;
  activeCore?: CoreNode;
  scopedMcus: AppState['microcontrollers'];
  onAddCore: () => void;
  onConfigureCore: (coreId?: string) => void;
  onSyncCore: (coreId?: string) => void;
  onOpenConnections?: () => void;
  onOpenObservability?: () => void;
  onOpenHardwareTab: () => void;
  onOpenAdvancedTab: () => void;
}

function formatHubHealth(status: AppState['coreStatus']['status']): {
  label: string;
  tone: string;
  summary: string;
} {
  switch (status) {
    case 'connected':
      return {
        label: 'Connected',
        tone: 'border-success-border bg-success-bg text-success',
        summary: 'Hub telemetry and command dispatch are online.',
      };
    case 'connecting':
      return {
        label: 'Connecting',
        tone: 'border-warning-border bg-warning-bg text-warning',
        summary: 'Establishing transport session with the active hub.',
      };
    case 'error':
      return {
        label: 'Attention needed',
        tone: 'border-error-border bg-error-bg text-error',
        summary: 'Hub reported a connection error. Review Connections or Observability.',
      };
    case 'disconnected':
      return {
        label: 'Disconnected',
        tone: 'border-warning-border bg-warning-bg text-warning',
        summary: 'Hub is paired but currently offline.',
      };
    default:
      return {
        label: 'Not configured',
        tone: 'border-border bg-secondary text-ink-muted',
        summary: 'Add a RuangKitCore hub or configure Cloud MQTT in Settings → Connections.',
      };
  }
}

export const HardwareOverviewPane: React.FC<HardwareOverviewPaneProps> = ({
  state,
  activeCore,
  scopedMcus,
  onAddCore,
  onConfigureCore,
  onSyncCore,
  onOpenConnections,
  onOpenObservability,
  onOpenHardwareTab,
  onOpenAdvancedTab,
}) => {
  const health = formatHubHealth(state.coreStatus.status);
  const tuyaLocalOnline = activeCore?.tuyaStatus?.localDevicesOnline ?? state.coreStatus.tuyaLocalOnline ?? 0;
  const tuyaCloudConfigured = activeCore?.tuyaStatus?.clientIdSet ?? state.tuyaStatus.clientIdSet;
  const tuyaCloudStatus = activeCore?.tuyaStatus?.cloudStatus ?? state.tuyaStatus.cloudStatus;
  const tuyaCloudLabel = tuyaCloudConfigured
    ? `Cloud ${tuyaCloudStatus}`
    : 'Cloud not configured';
  const zigbeeOnline = activeCore?.zigbeeOnline ?? state.coreStatus.zigbeeOnline;
  const cloudMqttStatus = state.cloudMqtt?.status || 'unconfigured';

  return (
    <div className="space-y-4">
      {/* Primary Hub Health & Quick Actions */}
      <section className="rk-card p-5 space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0 space-y-1">
            <div className="flex items-center gap-2 flex-wrap">
              <span
                className={`inline-flex items-center px-2.5 py-0.5 rounded-full border text-[11px] font-semibold ${health.tone}`}
              >
                {health.label}
              </span>
              <h2 className="text-base font-semibold text-ink truncate">
                {activeCore ? activeCore.name : 'No active hub'}
              </h2>
              {state.coreStatus.latencyMs !== undefined && (
                <span className="text-[11px] font-mono text-ink-muted tabular-nums">
                  {state.coreStatus.latencyMs}ms
                </span>
              )}
            </div>
            <p className="text-xs text-ink-muted">{health.summary}</p>
            {activeCore && (
              <p className="text-[11px] font-mono text-ink-subtle truncate">
                {state.coreStatus.urlDisplay || activeCore.coreKey} · {state.coreStatus.transportMode}
              </p>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {activeCore && state.coreStatus.status === 'connected' && (
              <button
                type="button"
                onClick={() => onSyncCore(activeCore.id)}
                className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full bg-secondary hover:bg-secondary-hover text-ink text-xs font-semibold transition-colors"
              >
                <RefreshCw className="w-3.5 h-3.5" /> Sync
              </button>
            )}
            <button
              type="button"
              onClick={() => (activeCore ? onConfigureCore(activeCore.id) : onAddCore())}
              className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full bg-primary hover:bg-primary-hover text-on-primary text-xs font-semibold transition-colors"
            >
              <Plus className="w-3.5 h-3.5" /> {activeCore ? 'Hub Setup' : 'Add Hub'}
            </button>
          </div>
        </div>

        {/* Actionable guidance when unconfigured or degraded */}
        {(!activeCore || state.coreStatus.status !== 'connected') && (
          <div className="rounded-2xl bg-surface-subtle border border-border p-4 flex flex-wrap items-center justify-between gap-3">
            <div className="min-w-0">
              <div className="text-xs font-semibold text-ink">
                {!activeCore ? 'Pair your first RuangKitCore hub' : 'Connection diagnostics'}
              </div>
              <p className="text-xs text-ink-muted mt-0.5">
                {!activeCore
                  ? 'Install RuangKitCore and configure HTTP or Cloud MQTT transport in Settings → Connections.'
                  : state.coreStatus.error || 'Verify hub URL/credentials in Settings → Connections or inspect App logs in Observability.'}
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {onOpenConnections && (
                <button
                  type="button"
                  onClick={onOpenConnections}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-surface text-ink text-xs font-semibold border border-border hover:border-border-strong transition-colors"
                >
                  <Settings className="w-3.5 h-3.5" /> Settings → Connections
                </button>
              )}
              {onOpenObservability && (
                <button
                  type="button"
                  onClick={onOpenObservability}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-surface text-ink text-xs font-semibold border border-border hover:border-border-strong transition-colors"
                >
                  <ExternalLink className="w-3.5 h-3.5" /> Observability
                </button>
              )}
            </div>
          </div>
        )}
      </section>

      {/* Connection & Integration Status Grid */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="rk-card p-4 space-y-1.5">
          <div className="flex items-center justify-between text-xs text-ink-muted">
            <span>Core Transport</span>
            <Activity className="w-4 h-4 text-accent" />
          </div>
          <div className="text-sm font-semibold text-ink capitalize">
            {state.coreStatus.transportMode}
          </div>
          <div className="text-xs text-ink-muted tabular-nums">
            {activeCore ? `${activeCore.deviceCount} devices reported` : 'No active hub'}
          </div>
        </div>

        <div className="rk-card p-4 space-y-1.5">
          <div className="flex items-center justify-between text-xs text-ink-muted">
            <span>Cloud MQTT</span>
            <Radio className="w-4 h-4 text-accent" />
          </div>
          <div className="text-sm font-semibold text-ink capitalize">{cloudMqttStatus}</div>
          <div className="text-xs text-ink-muted truncate font-mono">
            {state.cloudMqtt?.brokerUrl || 'Not configured'}
          </div>
        </div>

        <div className="rk-card p-4 space-y-1.5">
          <div className="flex items-center justify-between text-xs text-ink-muted">
            <span>Tuya</span>
            <Wifi className="w-4 h-4 text-accent" />
          </div>
          <div className="text-sm font-semibold text-ink tabular-nums">
            {tuyaLocalOnline} local online
          </div>
          <div className="text-xs text-ink-muted">{tuyaCloudLabel}</div>
        </div>

        <div className="rk-card p-4 space-y-1.5">
          <div className="flex items-center justify-between text-xs text-ink-muted">
            <span>Zigbee &amp; Hardware</span>
            <Cpu className="w-4 h-4 text-accent" />
          </div>
          <div className="text-sm font-semibold text-ink">
            Zigbee {zigbeeOnline ? 'Online' : 'Offline'}
          </div>
          <div className="text-xs text-ink-muted tabular-nums">
            {scopedMcus.length} hardware {scopedMcus.length === 1 ? 'node' : 'nodes'}
          </div>
        </div>
      </div>

      {/* Configured Hubs & Cross-Links */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
        <section className="lg:col-span-7 rk-card p-5 space-y-3">
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-semibold text-ink">Configured Hubs</h3>
            <span className="text-xs text-ink-muted tabular-nums">{state.cores.length} total</span>
          </div>
          {state.cores.length === 0 ? (
            <div className="py-6 text-center space-y-2">
              <p className="text-xs text-ink-muted">No hubs registered in this workspace yet.</p>
              <button
                type="button"
                onClick={onAddCore}
                className="px-3.5 py-1.5 rounded-full bg-secondary hover:bg-secondary-hover text-ink text-xs font-semibold transition-colors"
              >
                Add Hub
              </button>
            </div>
          ) : (
            <div className="space-y-2">
              {state.cores.map((core) => (
                <div
                  key={core.id}
                  className="rounded-2xl bg-surface-subtle px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2"
                >
                  <div className="min-w-0">
                    <div className="text-xs font-semibold text-ink truncate">{core.name}</div>
                    <div className="text-[11px] font-mono text-ink-muted truncate">
                      {core.transportMode} · {core.status} · {core.deviceCount} devices
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => onConfigureCore(core.id)}
                    className="px-3 py-1 rounded-full bg-surface border border-border text-[11px] font-semibold text-ink hover:border-border-strong transition-colors"
                  >
                    Configure
                  </button>
                </div>
              ))}
            </div>
          )}
        </section>

        <section className="lg:col-span-5 rk-card p-5 space-y-3">
          <h3 className="text-sm font-semibold text-ink">Related Workspace Tools</h3>
          <p className="text-xs text-ink-muted">
            Configuration lives in Settings → Connections; App diagnostics and trace history live in Observability.
          </p>
          <div className="flex flex-wrap gap-2 pt-1">
            <button
              type="button"
              onClick={onOpenHardwareTab}
              className="px-3 py-1.5 rounded-full bg-secondary hover:bg-secondary-hover text-ink text-xs font-semibold transition-colors"
            >
              Inspect Hardware Nodes
            </button>
            <button
              type="button"
              onClick={onOpenAdvancedTab}
              className="px-3 py-1.5 rounded-full bg-secondary hover:bg-secondary-hover text-ink text-xs font-semibold transition-colors"
            >
              Open Advanced Diagnostics
            </button>
            {onOpenConnections && (
              <button
                type="button"
                onClick={onOpenConnections}
                className="px-3 py-1.5 rounded-full bg-surface border border-border text-ink text-xs font-semibold hover:border-border-strong transition-colors"
              >
                Settings → Connections
              </button>
            )}
            {onOpenObservability && (
              <button
                type="button"
                onClick={onOpenObservability}
                className="px-3 py-1.5 rounded-full bg-surface border border-border text-ink text-xs font-semibold hover:border-border-strong transition-colors"
              >
                Observability
              </button>
            )}
          </div>
        </section>
      </div>
    </div>
  );
};
