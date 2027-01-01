import React, { useEffect, useState } from 'react';
import { Check, LogOut, Plus, RefreshCw, RotateCcw, Server, Trash2 } from 'lucide-react';
import { AppState, AuthUser, HouseholdMember, WorkspaceInvitationInfo, WorkspaceSummary } from '@ruangkit/contracts';
import { CoreInstallerCard } from './CoreInstallerCard.tsx';
import { WorkspaceSharingCard } from './WorkspaceSharingCard.tsx';
import { AvatarIllustration } from '../../shared/ui/Primitives.tsx';
import { Pagination, usePagination } from '../../shared/ui/Pagination.tsx';

interface ProfileSettingsViewProps {
  state: AppState;
  user: AuthUser;
  token?: string;
  workspaces?: WorkspaceSummary[];
  activeWorkspaceId?: string;
  pendingInvitations?: WorkspaceInvitationInfo[];
  onSwitchWorkspace?: (workspaceId: string) => void;
  onRefreshWorkspaces?: () => Promise<void>;
  onUpdateProfile: (patch: Partial<AppState['profile']>) => void;
  onAddMember: (member: Omit<HouseholdMember, 'id' | 'mapX' | 'mapY'>) => void;
  onRemoveMember: (memberId: string) => void;
  onOpenMqttConnect: () => void;
  onOpenCoreConnect: (coreId?: string) => void;
  onSyncCore: (coreId?: string) => void;
  onRemoveCore: (coreId: string) => void;
  onResetWorkspace: () => void;
  onLogout: () => void;
  onNotifyError: (title: string, message?: string) => void;
}

const MEMBER_PAGE_SIZES = [8, 16, 32] as const;
const CORE_PAGE_SIZES = [6, 12, 24] as const;

export const ProfileSettingsView: React.FC<ProfileSettingsViewProps> = ({
  state,
  user,
  token = '',
  workspaces = [],
  activeWorkspaceId = user.id,
  pendingInvitations = [],
  onSwitchWorkspace,
  onRefreshWorkspaces,
  onUpdateProfile,
  onAddMember,
  onRemoveMember,
  onOpenMqttConnect,
  onOpenCoreConnect,
  onSyncCore,
  onRemoveCore,
  onResetWorkspace,
  onLogout,
  onNotifyError,
}) => {
  const [editing, setEditing] = useState(false);
  const [nameInput, setNameInput] = useState(state.profile.name);
  const [emailInput, setEmailInput] = useState(state.profile.email);
  const [profileErrors, setProfileErrors] = useState<Record<string, string>>({});
  const [saved, setSaved] = useState(false);

  const [addingMember, setAddingMember] = useState(false);
  const [memName, setMemName] = useState('');
  const [memRole, setMemRole] = useState<HouseholdMember['role']>('Member');
  const [memError, setMemError] = useState('');
  const memberPagination = usePagination({
    totalItems: state.members.length,
    initialPageSize: 8,
    pageSizeOptions: MEMBER_PAGE_SIZES,
  });
  const corePagination = usePagination({
    totalItems: state.cores.length,
    initialPageSize: 6,
    pageSizeOptions: CORE_PAGE_SIZES,
  });
  const visibleMembers = memberPagination.slicePage(state.members);
  const visibleCores = corePagination.slicePage(state.cores);

  useEffect(() => {
    setNameInput(state.profile.name);
    setEmailInput(state.profile.email);
  }, [state.profile.name, state.profile.email]);

  const handleSave = (e: React.FormEvent) => {
    e.preventDefault();
    const errs: Record<string, string> = {};
    if (nameInput.trim().length < 2) errs.name = 'Name min 2 characters.';
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(emailInput.trim())) errs.email = 'Valid email required.';
    if (Object.keys(errs).length > 0) {
      const msg = Object.values(errs)[0];
      setProfileErrors(errs);
      onNotifyError('Invalid profile', msg);
      return;
    }
    setProfileErrors({});
    onUpdateProfile({
      name: nameInput.trim(),
      email: emailInput.trim(),
    });
    setEditing(false);
    setSaved(true);
    window.setTimeout(() => setSaved(false), 1500);
  };

  const handleAddMember = (e: React.FormEvent) => {
    e.preventDefault();
    if (memName.trim().length < 2) {
      const msg = 'Name min 2 characters.';
      setMemError(msg);
      onNotifyError('Invalid member', msg);
      return;
    }
    setMemError('');
    const variants: HouseholdMember['avatarVariant'][] = ['nadia', 'bima', 'clara', 'dion'];
    const activeCoreName =
      state.cores.find((c) => c.id === state.activeCoreId)?.name ||
      state.homes[0]?.name ||
      'Home';
    onAddMember({
      name: memName.trim(),
      email: `${memName.trim().toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, '.').replace(/^\.+|\.+$/g, '') || `member-${state.members.length + 1}`}@ruangkit.io`,
      role: memRole,
      avatarVariant: variants[state.members.length % variants.length],
      locationLabel: activeCoreName,
      atHome: true,
    });
    setMemName('');
    setAddingMember(false);
  };

  return (
    <div className="space-y-5 pb-24 md:pb-6 rk-animate-in">
      <section className="rk-card p-6">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-center gap-4 min-w-0">
            <AvatarIllustration variant={state.members[0]?.avatarVariant ?? 'raka'} size={64} />
            <div className="min-w-0">
              <div className="flex items-center gap-2 flex-wrap">
                <h1 className="text-xl font-bold text-ink truncate">
                  {state.profile.name}
                </h1>
                <span className="px-2.5 py-0.5 rounded-full bg-success-bg text-success text-xs font-semibold shrink-0">
                  {state.profile.plan}
                </span>
              </div>
              <p className="text-xs text-ink-muted mt-0.5 truncate">
                {state.profile.email}
              </p>
              <div className="mt-2.5 flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => {
                    setEditing((v) => !v);
                    setProfileErrors({});
                  }}
                  className="px-3.5 py-1.5 rounded-full bg-primary hover:bg-primary-hover text-on-primary text-xs font-semibold"
                >
                  {editing ? 'Close' : 'Edit'}
                </button>
                {saved && (
                  <span className="text-xs font-semibold text-accent inline-flex items-center gap-1">
                    <Check className="w-3.5 h-3.5" /> Saved
                  </span>
                )}
              </div>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => {
                if (window.confirm('Reset this workspace? This will remove its devices, rooms, groups, and automations.')) {
                  onResetWorkspace();
                }
              }}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-full bg-secondary hover:bg-secondary-hover text-ink-muted text-xs font-semibold"
            >
              <RotateCcw className="w-3.5 h-3.5" /> Reset
            </button>
            <button
              type="button"
              onClick={onLogout}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-full bg-error-bg text-error text-xs font-semibold"
            >
              <LogOut className="w-3.5 h-3.5" /> Sign out
            </button>
          </div>
        </div>

        {editing && (
          <form
            onSubmit={handleSave}
            className="mt-4 pt-4 border-t border-border grid grid-cols-1 sm:grid-cols-3 gap-3 items-start"
            noValidate
          >
            <div>
              <input
                type="text"
                aria-label="Profile name"
                aria-invalid={Boolean(profileErrors.name)}
                value={nameInput}
                onChange={(e) => setNameInput(e.target.value)}
                placeholder="Name"
                className={`w-full px-3.5 py-2 rounded-xl bg-surface-subtle border text-sm text-ink ${
                  profileErrors.name ? 'border-error' : 'border-border-strong'
                }`}
              />
              {profileErrors.name && (
                <p role="alert" className="mt-1 text-[11px] text-error font-medium">
                  {profileErrors.name}
                </p>
              )}
            </div>
            <div>
              <input
                type="email"
                aria-label="Profile email"
                aria-invalid={Boolean(profileErrors.email)}
                value={emailInput}
                onChange={(e) => setEmailInput(e.target.value)}
                placeholder="Email"
                className={`w-full px-3.5 py-2 rounded-xl bg-surface-subtle border text-sm text-ink ${
                  profileErrors.email ? 'border-error' : 'border-border-strong'
                }`}
              />
              {profileErrors.email && (
                <p role="alert" className="mt-1 text-[11px] text-error font-medium">
                  {profileErrors.email}
                </p>
              )}
            </div>
            <button
              type="submit"
              className="py-2.5 rounded-xl bg-primary hover:bg-primary-hover text-on-primary text-xs font-semibold"
            >
              Save
            </button>
          </form>
        )}
      </section>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <section className="rk-card p-6 space-y-4">
          <div className="flex items-center justify-between">
            <h2 className="text-base font-semibold text-ink">Access</h2>
            <button
              type="button"
              onClick={() => {
                setAddingMember((v) => !v);
                setMemError('');
              }}
              className="w-8 h-8 rounded-full bg-secondary text-ink flex items-center justify-center"
              aria-label="Add member"
            >
              <Plus className="w-4 h-4" />
            </button>
          </div>

          {addingMember && (
            <form onSubmit={handleAddMember} className="space-y-2" noValidate>
              <div className="flex flex-wrap sm:flex-nowrap gap-2">
                <input
                  type="text"
                  aria-label="Member name"
                  aria-invalid={Boolean(memError)}
                  value={memName}
                  onChange={(e) => setMemName(e.target.value)}
                  placeholder="Name"
                  className={`flex-1 min-w-[140px] px-3 py-2 rounded-xl bg-surface-subtle border text-xs text-ink ${
                    memError ? 'border-error' : 'border-border-strong'
                  }`}
                />
                <div className="flex gap-2 shrink-0">
                  <select
                    value={memRole}
                    onChange={(e) => setMemRole(e.target.value as HouseholdMember['role'])}
                    className="px-2.5 py-2 rounded-xl bg-surface-subtle border border-border-strong text-xs text-ink"
                  >
                    <option value="Member">Member</option>
                    <option value="Guest">Guest</option>
                  </select>
                  <button
                    type="submit"
                    className="px-3.5 py-2 rounded-xl bg-primary hover:bg-primary-hover text-on-primary text-xs font-semibold"
                  >
                    Add
                  </button>
                </div>
              </div>
              {memError && (
                <p role="alert" className="text-[11px] text-error font-medium">
                  {memError}
                </p>
              )}
            </form>
          )}

          <div className="divide-y divide-border">
            {visibleMembers.map((member) => (
              <div key={member.id} className="py-2.5 flex items-center justify-between gap-3">
                <div className="flex items-center gap-3 min-w-0">
                  <AvatarIllustration variant={member.avatarVariant} size={36} />
                  <div className="min-w-0">
                    <div className="text-sm font-semibold text-ink truncate">
                      {member.name}
                    </div>
                    <div className="text-xs text-ink-muted">{member.role}</div>
                  </div>
                </div>
                {member.role !== 'Administrator' && (
                  <button
                    type="button"
                    onClick={() => {
                      if (window.confirm(`Remove ${member.name} from this household?`)) onRemoveMember(member.id);
                    }}
                    aria-label={`Remove ${member.name}`}
                    className="w-8 h-8 rounded-full text-ink-subtle hover:text-error flex items-center justify-center"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>
            ))}
          </div>
          <Pagination
            page={memberPagination.page}
            pageCount={memberPagination.pageCount}
            pageSize={memberPagination.pageSize}
            totalItems={state.members.length}
            pageSizeOptions={MEMBER_PAGE_SIZES}
            onPageChange={memberPagination.setPage}
            onPageSizeChange={memberPagination.setPageSize}
          />
        </section>

        {token && onSwitchWorkspace && onRefreshWorkspaces && (
          <WorkspaceSharingCard
            token={token}
            workspaces={workspaces}
            activeWorkspaceId={activeWorkspaceId}
            pendingInvitations={pendingInvitations}
            onSwitchWorkspace={onSwitchWorkspace}
            onRefreshWorkspaces={onRefreshWorkspaces}
            onNotifyError={onNotifyError}
          />
        )}

        <section className="rk-card p-6 space-y-4">
          <h2 className="text-base font-semibold text-ink">Gateway</h2>

          <div className="flex items-center justify-between gap-3 pb-4 border-b border-border">
            <div className="flex items-center gap-3 min-w-0">
              <div className="w-9 h-9 rounded-full bg-success-bg text-success flex items-center justify-center shrink-0">
                <Server className="w-4 h-4" />
              </div>
              <div className="min-w-0">
                <div className="text-sm font-semibold text-ink">
                  Cloud Broker
                </div>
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

          <div className="space-y-2.5">
            {state.cores.length === 0 ? (
              <p className="text-xs text-ink-muted">
                No Core nodes saved yet.
              </p>
            ) : (
              visibleCores.map((core) => (
                <div key={core.id} className="flex flex-wrap sm:flex-nowrap items-start sm:items-center justify-between gap-2.5">
                  <div className="flex items-center gap-3 min-w-0 flex-1">
                    <div className="w-9 h-9 rounded-full bg-success-bg text-success flex items-center justify-center shrink-0">
                      <Server className="w-4 h-4" />
                    </div>
                    <div className="min-w-0">
                      <div className="text-sm font-semibold text-ink truncate">
                        {core.name} · {core.deviceCount}
                      </div>
                      <div className="text-xs text-ink-muted font-mono truncate">
                        {core.transportMode === 'hybrid'
                          ? 'Direct + MQTTS'
                          : core.transportMode === 'cloud-mqtt'
                            ? 'Cloud MQTTS'
                            : 'Direct Core'}{' '}
                        · {core.status}
                        {core.urlDisplay ? ` · ${core.urlDisplay}` : ''}
                      </div>
                      {core.status === 'connected' && (
                        <div className="text-[10px] text-ink-muted font-mono truncate mt-0.5">
                          Local MQTT: {core.mqttStatus.status} · Tuya: {core.tuyaStatus.localDevicesOnline} local · ZB: {core.zigbeeOnline ? 'on' : 'off'}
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
                        className="w-8 h-8 rounded-full bg-secondary text-ink flex items-center justify-center"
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
                        if (window.confirm(`Remove ${core.name}?`)) onRemoveCore(core.id);
                      }}
                      aria-label={`Remove ${core.name}`}
                      className="w-8 h-8 rounded-full bg-error-bg text-error flex items-center justify-center"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              ))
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
      </div>

      <CoreInstallerCard />
    </div>
  );
};
