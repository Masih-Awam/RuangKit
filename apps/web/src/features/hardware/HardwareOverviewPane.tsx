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
        summary: 'Establishing session with the active hub.',
      };
    case 'error':
      return {
        label: 'Attention needed',
        tone: 'border-error-border bg-error-bg text-error',
        summary: 'Hub reported a connection error.',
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
        summary: 'Add a hub or configure connections in Settings → Connections.',
      };
  }
}

function formatCloudMqttStatus(status: AppState['cloudMqtt'] extends infer T
  ? T extends { status?: infer S }
    ? S
    : undefined
  : undefined): string {
  switch (status) {
    case 'connected':
      return 'Connected';
    case 'connecting':
      return 'Connecting';
    case 'disconnected':
      return 'Offline';
    case 'error':
      return 'Attention needed';
    case 'unconfigured':
      return 'Not configured';
    default:
      return 'Unknown';
  }
}

function formatTuyaSummary(
  activeCore: CoreNode | undefined,
  tuyaLocalOnline: number | undefined,
  tuyaCloudConfigured: boolean | undefined,
  tuyaCloudStatus: AppState['tuyaStatus']['cloudStatus'] | undefined
): string {
  if (!activeCore) return 'Not configured';
  const parts: string[] = [];
  if (typeof tuyaLocalOnline === 'number') {
    parts.push(`${tuyaLocalOnline} local online`);
  }
  if (tuyaCloudConfigured) {
    parts.push(`Cloud ${tuyaCloudStatus ?? 'unknown'}`);
  }
  if (parts.length === 0) return 'Unknown';
  return parts.join(' · ');
}

function formatZigbeeSummary(
  activeCore: CoreNode | undefined,
  zigbeeOnline: boolean | undefined
): string {
  if (!activeCore) return 'Not configured';
  if (zigbeeOnline === true) return 'Online';
  if (zigbeeOnline === false) return 'Offline';
  return 'Unknown';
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
}) => {
  const coreStatusValue = activeCore?.status ?? state.coreStatus.status;
  const coreError = activeCore?.error ?? state.coreStatus.error;
  const health = formatHubHealth(coreStatusValue);
  const tuyaLocalOnline = activeCore?.tuyaStatus?.localDevicesOnline ?? state.coreStatus.tuyaLocalOnline;
  const tuyaCloudConfigured = activeCore?.tuyaStatus?.clientIdSet ?? state.tuyaStatus?.clientIdSet;
  const tuyaCloudStatus = activeCore?.tuyaStatus?.cloudStatus ?? state.tuyaStatus?.cloudStatus;
  const zigbeeOnline = activeCore?.zigbeeOnline ?? state.coreStatus.zigbeeOnline;
  const showDiagnosticsActions = !activeCore || coreStatusValue !== 'connected';

  const integrations = [
    {
      id: 'core',
      label: 'Core Hub',
      status: activeCore ? health.label : 'Not configured',
      icon: Activity,
    },
    {
      id: 'mqtt',
      label: 'Cloud MQTT',
      status: formatCloudMqttStatus(state.cloudMqtt?.status),
      icon: Radio,
    },
    {
      id: 'tuya',
      label: 'Tuya',
      status: formatTuyaSummary(activeCore, tuyaLocalOnline, tuyaCloudConfigured, tuyaCloudStatus),
      icon: Wifi,
    },
    {
      id: 'zigbee',
      label: 'Zigbee',
      status: formatZigbeeSummary(activeCore, zigbeeOnline),
      icon: Cpu,
    },
  ];

  return (
    <div className="space-y-4">
      {/* Compact Hub Health Card */}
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
            </div>
            <p className="text-xs text-ink-muted">{health.summary}</p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {activeCore && coreStatusValue === 'connected' && (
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

        {showDiagnosticsActions && (
          <div className="rounded-2xl bg-surface-subtle border border-border p-4 flex flex-wrap items-center justify-between gap-3">
            <div className="min-w-0">
              <div className="text-xs font-semibold text-ink">
                {!activeCore ? 'Pair your first RuangKitCore hub' : 'Connection diagnostics'}
              </div>
              <p className="text-xs text-ink-muted mt-0.5">
                {!activeCore
                  ? 'Install RuangKitCore and configure transport in Settings → Connections.'
                  : coreError || 'Verify connection settings in Settings → Connections or inspect App logs in Observability.'}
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

      {/* Integration Status List */}
      <section className="rk-card divide-y divide-border">
        <div className="px-5 py-3.5 flex items-center justify-between">
          <h3 className="text-sm font-semibold text-ink">Integrations</h3>
          <button
            type="button"
            onClick={onOpenHardwareTab}
            className="text-xs font-semibold text-accent hover:underline tabular-nums"
          >
            {scopedMcus.length} hardware {scopedMcus.length === 1 ? 'node' : 'nodes'}
          </button>
        </div>
        {integrations.map((item) => {
          const Icon = item.icon;
          return (
            <div key={item.id} className="px-5 py-3 flex items-center justify-between gap-3">
              <div className="flex items-center gap-2.5 min-w-0">
                <Icon className="w-4 h-4 text-ink-muted shrink-0" />
                <span className="text-xs font-semibold text-ink">{item.label}</span>
              </div>
              <span className="text-xs text-ink-muted text-right">{item.status}</span>
            </div>
          );
        })}
      </section>
    </div>
  );
};
