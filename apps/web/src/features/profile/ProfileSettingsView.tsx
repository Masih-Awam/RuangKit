import React from 'react';
import { LogOut, Moon, Plus, RefreshCw, Server, Sun, Trash2, Wifi } from 'lucide-react';
import { AppState, AuthUser, CoreNode, WorkspaceInvitationInfo, WorkspaceSummary } from '@ruangkit/contracts';
import { CoreInstallerCard } from './CoreInstallerCard.tsx';
import { WorkspaceSharingCard } from './WorkspaceSharingCard.tsx';
import { AvatarIllustration } from '../../shared/ui/Primitives.tsx';
import { Pagination, usePagination } from '../../shared/ui/Pagination.tsx';

export type SettingsSection = 'account' | 'workspace' | 'connections' | 'observability';

interface ProfileSettingsViewProps {
  section?: 'account' | 'workspace' | 'connections';
  state: AppState;
  user: AuthUser;
  token?: string;
  theme?: 'light' | 'dark';
  onChangeTheme?: (next: 'light' | 'dark') => void;
  workspaces?: WorkspaceSummary[];
  activeWorkspaceId?: string;
  pendingInvitations?: WorkspaceInvitationInfo[];
  onSwitchWorkspace?: (workspaceId: string) => void;
  onRefreshWorkspaces?: () => Promise<void>;
  onOpenMqttConnect: () => void;
  onOpenAddCore?: () => void;
  onOpenCoreConnect: (coreId?: string) => void;
  onSyncCore: (coreId?: string) => void;
  onRemoveCore: (coreId: string) => void;
  onResetWorkspace: () => void;
  onLogout: () => void;
  onNotifyError: (title: string, message?: string) => void;
}

const CORE_PAGE_SIZES = [6, 12, 24] as const;

function formatCoreStatusLabel(status: CoreNode['status']): { label: string; badgeClass: string } {
  if (status === 'connected') {
    return { label: 'Connected', badgeClass: 'bg-success-bg text-success border border-success-border' };
  }
  if (status === 'connecting') {
    return { label: 'Connecting…', badgeClass: 'bg-warning-bg text-warning border border-warning-border' };
  }
  return { label: 'Offline', badgeClass: 'bg-secondary text-ink-muted border border-border' };
}

function formatTransportLabel(mode: CoreNode['transportMode']): string {
  if (mode === 'hybrid') return 'Direct + Cloud MQTTS';
  if (mode === 'cloud-mqtt') return 'Cloud MQTTS';
  return 'Direct HTTP';
}

export const ProfileSettingsView: React.FC<ProfileSettingsViewProps> = ({
  section = 'account',
  state,
  user,
  token = '',
  theme = 'light',
  onChangeTheme,
  workspaces = [],
  activeWorkspaceId = user.id,
  pendingInvitations = [],
  onSwitchWorkspace,
  onRefreshWorkspaces,
  onOpenMqttConnect,
  onOpenAddCore,
  onOpenCoreConnect,
  onSyncCore,
  onRemoveCore,
  onResetWorkspace,
  onLogout,
  onNotifyError,
}) => {
  const corePagination = usePagination({
    totalItems: state.cores.length,
    initialPageSize: 6,
    pageSizeOptions: CORE_PAGE_SIZES,
  });
  const visibleCores = corePagination.slicePage(state.cores);

  if (section === 'account') {
    return (
      <div className="space-y-4 pb-24 md:pb-6 rk-animate-in">
        <section className="rk-card p-5 sm:p-6 space-y-5">
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div className="flex items-center gap-4 min-w-0">
              <AvatarIllustration variant={state.members[0]?.avatarVariant ?? 'raka'} size={56} />
              <div className="min-w-0">
                <div className="flex items-center gap-2 flex-wrap">
                  <h1 className="text-lg font-bold text-ink truncate">
                    {user.name || state.profile.name}
                  </h1>
                  <span className="px-2.5 py-0.5 rounded-full bg-info-bg text-info border border-info-border text-[11px] font-semibold shrink-0">
                    Masih Awam Nexus
                  </span>
                </div>
                <p className="text-xs text-ink-muted mt-0.5 truncate">
                  {user.email || state.profile.email}
                </p>
                <p className="text-[11px] text-ink-subtle mt-1">
                  Identity profile is managed by Masih Awam Nexus (read-only).
                </p>
              </div>
            </div>

            <button
              type="button"
              onClick={onLogout}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-full bg-error-bg text-error border border-error-border text-xs font-semibold shrink-0"
            >
              <LogOut className="w-3.5 h-3.5" /> Sign out
            </button>
          </div>

          {onChangeTheme && (
            <div className="pt-4 border-t border-border flex flex-wrap items-center justify-between gap-3">
              <div>
                <div className="text-sm font-semibold text-ink">Appearance</div>
                <div className="text-xs text-ink-muted">Choose light or dark mode for this browser.</div>
              </div>
              <div className="inline-flex rounded-full bg-secondary p-1 border border-border">
                <button
                  type="button"
                  onClick={() => onChangeTheme('light')}
                  aria-pressed={theme === 'light'}
                  className={`inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full text-xs font-semibold transition-colors ${
                    theme === 'light' ? 'bg-selected text-accent ring-1 ring-selected-border' : 'text-ink-muted hover:text-ink'
                  }`}
                >
                  <Sun className="w-3.5 h-3.5" /> Light
                </button>
                <button
                  type="button"
                  onClick={() => onChangeTheme('dark')}
                  aria-pressed={theme === 'dark'}
                  className={`inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full text-xs font-semibold transition-colors ${
                    theme === 'dark' ? 'bg-selected text-accent ring-1 ring-selected-border' : 'text-ink-muted hover:text-ink'
                  }`}
                >
                  <Moon className="w-3.5 h-3.5" /> Dark
                </button>
              </div>
            </div>
          )}
        </section>
      </div>
    );
  }

  if (section === 'workspace') {
    return (
      <div className="space-y-4 pb-24 md:pb-6 rk-animate-in">
        {token && onSwitchWorkspace && onRefreshWorkspaces ? (
          <WorkspaceSharingCard
            token={token}
            workspaces={workspaces}
            activeWorkspaceId={activeWorkspaceId}
            pendingInvitations={pendingInvitations}
            onSwitchWorkspace={onSwitchWorkspace}
            onRefreshWorkspaces={onRefreshWorkspaces}
            onResetWorkspace={onResetWorkspace}
            onNotifyError={onNotifyError}
          />
        ) : (
          <section className="rk-card p-6 text-xs text-ink-muted">
            Sign in to manage workspace sharing and invitations.
          </section>
        )}
      </div>
    );
  }

  return (
    <div className="space-y-4 pb-24 md:pb-6 rk-animate-in">
      <section className="rk-card p-5 sm:p-6 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-base font-semibold text-ink">Core Nodes</h2>
            <p className="text-xs text-ink-muted">
              Manage local or remote RuangKit Core gateways linked to this workspace.
            </p>
          </div>
          <button
            type="button"
            onClick={() => (onOpenAddCore ? onOpenAddCore() : onOpenCoreConnect())}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-full bg-primary hover:bg-primary-hover text-on-primary text-xs font-semibold shrink-0"
          >
            <Plus className="w-3.5 h-3.5" /> Add Core
          </button>
        </div>

        <div className="divide-y divide-border">
          {state.cores.length === 0 ? (
            <p className="py-4 text-xs text-ink-muted">
              No Core nodes connected yet. Add a Core node or use the Core Installer below.
            </p>
          ) : (
            visibleCores.map((core) => {
              const statusMeta = formatCoreStatusLabel(core.status);
              return (
                <div key={core.id} className="py-3 flex flex-wrap sm:flex-nowrap items-start sm:items-center justify-between gap-3">
                  <div className="flex items-start gap-3 min-w-0 flex-1">
                    <div className="w-9 h-9 rounded-full bg-success-bg text-success flex items-center justify-center shrink-0 mt-0.5">
                      <Server className="w-4 h-4" />
                    </div>
                    <div className="min-w-0 space-y-1">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="text-sm font-semibold text-ink truncate">{core.name}</span>
                        <span className={`px-2 py-0.5 rounded-full text-[11px] font-semibold ${statusMeta.badgeClass}`}>
                          {statusMeta.label}
                        </span>
                        <span className="text-xs text-ink-muted font-mono">
                          {core.deviceCount} {core.deviceCount === 1 ? 'device' : 'devices'}
                        </span>
                      </div>
                      <div className="text-xs text-ink-muted font-mono truncate">
                        {formatTransportLabel(core.transportMode)}
                        {core.urlDisplay ? ` · ${core.urlDisplay}` : ''}
                      </div>
                      {core.status === 'connected' && (
                        <div className="text-[11px] text-ink-muted font-mono truncate">
                          MQTT: {core.mqttStatus.status === 'connected' ? 'Connected' : 'Unconfigured'} · Tuya Local: {core.tuyaStatus.localDevicesOnline} online · Zigbee: {core.zigbeeOnline ? 'Online' : 'Offline'}
                        </div>
                      )}
                    </div>
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0">
                    {core.status === 'connected' && (
                      <button
                        type="button"
                        onClick={() => onSyncCore(core.id)}
                        aria-label={`Sync ${core.name}`}
                        className="w-8 h-8 rounded-full bg-secondary hover:bg-secondary-hover text-ink flex items-center justify-center"
                      >
                        <RefreshCw className="w-3.5 h-3.5" />
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => onOpenCoreConnect(core.id)}
                      className="px-3.5 py-2 rounded-full bg-primary hover:bg-primary-hover text-on-primary text-xs font-semibold"
                    >
                      Configure
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        if (window.confirm(`Remove ${core.name} from this workspace?`)) onRemoveCore(core.id);
                      }}
                      aria-label={`Remove ${core.name}`}
                      className="w-8 h-8 rounded-full bg-error-bg text-error flex items-center justify-center"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              );
            })
          )}
        </div>

        <Pagination
          page={corePagination.page}
          pageCount={corePagination.pageCount}
          pageSize={corePagination.pageSize}
          totalItems={state.cores.length}
          pageSizeOptions={CORE_PAGE_SIZES}
          onPageChange={corePagination.setPage}
          onPageSizeChange={corePagination.setPageSize}
        />
      </section>

      <section className="rk-card p-5 sm:p-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-9 h-9 rounded-full bg-info-bg text-info flex items-center justify-center shrink-0">
              <Wifi className="w-4 h-4" />
            </div>
            <div className="min-w-0">
              <div className="text-sm font-semibold text-ink">Cloud MQTT Broker</div>
              <div className="text-xs text-ink-muted font-mono truncate">
                {state.cloudMqtt?.brokerUrl || 'Not configured'}
              </div>
            </div>
          </div>
          <button
            type="button"
            onClick={onOpenMqttConnect}
            className="px-3.5 py-2 rounded-full bg-primary hover:bg-primary-hover text-on-primary text-xs font-semibold shrink-0"
          >
            Configure
          </button>
        </div>
      </section>

      <CoreInstallerCard defaultExpanded={state.cores.length === 0} />
    </div>
  );
};
