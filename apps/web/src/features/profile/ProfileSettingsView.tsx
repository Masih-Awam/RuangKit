import React, { useEffect, useState } from 'react';
import { Check, LogOut, Plus, RefreshCw, RotateCcw, Server, ShieldCheck, Trash2 } from 'lucide-react';
import { AppState, AuthUser, HouseholdMember } from '@ruangkit/contracts';
import { CoreInstallerCard } from './CoreInstallerCard.tsx';
import { AvatarIllustration } from '../../shared/ui/Primitives.tsx';

interface ProfileSettingsViewProps {
  state: AppState;
  user: AuthUser;
  onUpdateProfile: (patch: Partial<AppState['profile']>) => void;
  onAddMember: (member: Omit<HouseholdMember, 'id' | 'mapX' | 'mapY'>) => void;
  onRemoveMember: (memberId: string) => void;
  onOpenMqttConnect: () => void;
  onOpenCoreConnect: (coreId?: string) => void;
  onSyncCore: (coreId?: string) => void;
  onAddCore: () => void;
  onRemoveCore: (coreId: string) => void;
  onResetWorkspace: () => void;
  onLogout: () => void;
  onNotifyError: (title: string, message?: string) => void;
}

export const ProfileSettingsView: React.FC<ProfileSettingsViewProps> = ({
  state,
  user,
  onUpdateProfile,
  onAddMember,
  onRemoveMember,
  onOpenMqttConnect,
  onOpenCoreConnect,
  onSyncCore,
  onAddCore,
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
                <h1 className="text-xl font-bold text-[#142217] dark:text-[#EEF4EF] truncate">
                  {state.profile.name}
                </h1>
                <span className="px-2.5 py-0.5 rounded-full bg-[#E5F4DE] dark:bg-[#1E3317] text-[#457A20] dark:text-[#A3E635] text-xs font-semibold shrink-0">
                  {state.profile.plan}
                </span>
              </div>
              <p className="text-xs text-[#6C796F] dark:text-[#98A69B] mt-0.5 truncate">
                {user.role} · {state.profile.email}
              </p>
              <div className="mt-2.5 flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => {
                    setEditing((v) => !v);
                    setProfileErrors({});
                  }}
                  className="px-3.5 py-1.5 rounded-full bg-[#142217] dark:bg-[#A3E635] text-white dark:text-[#14260D] text-xs font-semibold"
                >
                  {editing ? 'Close' : 'Edit'}
                </button>
                {saved && (
                  <span className="text-xs font-semibold text-[#559129] dark:text-[#8CE63C] inline-flex items-center gap-1">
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
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-full bg-[#EFF4F0] dark:bg-[#1E2822] text-[#556358] dark:text-[#98A69B] text-xs font-semibold"
            >
              <RotateCcw className="w-3.5 h-3.5" /> Reset
            </button>
            <button
              type="button"
              onClick={onLogout}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-full bg-[#FDE8E4] dark:bg-[#3B1B16] text-[#C94127] dark:text-[#FCA5A5] text-xs font-semibold"
            >
              <LogOut className="w-3.5 h-3.5" /> Sign out
            </button>
          </div>
        </div>

        {editing && (
          <form
            onSubmit={handleSave}
            className="mt-4 pt-4 border-t border-[#E3EAE4] dark:border-[#2A362F] grid grid-cols-1 sm:grid-cols-3 gap-3 items-start"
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
                className={`w-full px-3.5 py-2 rounded-xl bg-[#F4F7F4] dark:bg-[#1E2822] border text-sm text-[#142217] dark:text-[#EEF4EF] ${
                  profileErrors.name ? 'border-[#D9482B]' : 'border-[#DCE5DD] dark:border-[#2A362F]'
                }`}
              />
              {profileErrors.name && (
                <p role="alert" className="mt-1 text-[11px] text-[#D9482B] font-medium">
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
                className={`w-full px-3.5 py-2 rounded-xl bg-[#F4F7F4] dark:bg-[#1E2822] border text-sm text-[#142217] dark:text-[#EEF4EF] ${
                  profileErrors.email ? 'border-[#D9482B]' : 'border-[#DCE5DD] dark:border-[#2A362F]'
                }`}
              />
              {profileErrors.email && (
                <p role="alert" className="mt-1 text-[11px] text-[#D9482B] font-medium">
                  {profileErrors.email}
                </p>
              )}
            </div>
            <button
              type="submit"
              className="py-2.5 rounded-xl bg-[#A3E635] text-[#14260D] text-xs font-semibold"
            >
              Save
            </button>
          </form>
        )}
      </section>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <section className="rk-card p-6 space-y-4">
          <div className="flex items-center justify-between">
            <h2 className="text-base font-semibold text-[#142217] dark:text-[#EEF4EF]">Access</h2>
            <button
              type="button"
              onClick={() => {
                setAddingMember((v) => !v);
                setMemError('');
              }}
              className="w-8 h-8 rounded-full bg-[#EFF4F0] dark:bg-[#232F28] text-[#142217] dark:text-[#EEF4EF] flex items-center justify-center"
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
                  className={`flex-1 min-w-[140px] px-3 py-2 rounded-xl bg-[#F4F7F4] dark:bg-[#1E2822] border text-xs text-[#142217] dark:text-[#EEF4EF] ${
                    memError ? 'border-[#D9482B]' : 'border-[#DCE5DD] dark:border-[#2A362F]'
                  }`}
                />
                <div className="flex gap-2 shrink-0">
                  <select
                    value={memRole}
                    onChange={(e) => setMemRole(e.target.value as HouseholdMember['role'])}
                    className="px-2.5 py-2 rounded-xl bg-[#F4F7F4] dark:bg-[#1E2822] border border-[#DCE5DD] dark:border-[#2A362F] text-xs text-[#142217] dark:text-[#EEF4EF]"
                  >
                    <option value="Member">Member</option>
                    <option value="Guest">Guest</option>
                  </select>
                  <button
                    type="submit"
                    className="px-3.5 py-2 rounded-xl bg-[#A3E635] text-[#14260D] text-xs font-semibold"
                  >
                    Add
                  </button>
                </div>
              </div>
              {memError && (
                <p role="alert" className="text-[11px] text-[#D9482B] font-medium">
                  {memError}
                </p>
              )}
            </form>
          )}

          <div className="divide-y divide-[#EEF3EE] dark:divide-[#232F28]">
            {state.members.map((member) => (
              <div key={member.id} className="py-2.5 flex items-center justify-between gap-3">
                <div className="flex items-center gap-3 min-w-0">
                  <AvatarIllustration variant={member.avatarVariant} size={36} />
                  <div className="min-w-0">
                    <div className="text-sm font-semibold text-[#142217] dark:text-[#EEF4EF] truncate">
                      {member.name}
                    </div>
                    <div className="text-xs text-[#6C796F] dark:text-[#98A69B]">{member.role}</div>
                  </div>
                </div>
                {member.role !== 'Administrator' && (
                  <button
                    type="button"
                    onClick={() => {
                      if (window.confirm(`Remove ${member.name} from this household?`)) onRemoveMember(member.id);
                    }}
                    aria-label={`Remove ${member.name}`}
                    className="w-8 h-8 rounded-full text-[#9AA79D] hover:text-[#D9482B] flex items-center justify-center"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>
            ))}
          </div>
        </section>

        <section className="rk-card p-6 space-y-4">
          <div className="flex items-center justify-between">
            <h2 className="text-base font-semibold text-[#142217] dark:text-[#EEF4EF]">Gateway</h2>
            <button
              type="button"
              onClick={onAddCore}
              className="inline-flex items-center gap-1 px-3 py-1 rounded-full bg-[#E5F4DE] dark:bg-[#1E3317] text-[#457A20] dark:text-[#A3E635] text-xs font-semibold"
            >
              <Plus className="w-3.5 h-3.5" /> Core
            </button>
          </div>

          <div className="flex items-center justify-between gap-3 pb-4 border-b border-[#E3EAE4] dark:border-[#2A362F]">
            <div className="flex items-center gap-3">
              <div className="w-9 h-9 rounded-full bg-[#E5F4DE] dark:bg-[#1E3317] text-[#457A20] dark:text-[#A3E635] flex items-center justify-center">
                <ShieldCheck className="w-4 h-4" />
              </div>
              <div>
                <div className="text-sm font-semibold text-[#142217] dark:text-[#EEF4EF]">2FA</div>
                <div className="text-xs text-[#6C796F] dark:text-[#98A69B]">Two-factor sign-in protection</div>
              </div>
            </div>
            <span className="px-2.5 py-1 rounded-full bg-[#EFF4F0] dark:bg-[#232F28] text-[#6C796F] dark:text-[#98A69B] text-[10px] font-semibold whitespace-nowrap">
              Coming soon
            </span>
          </div>

          <div className="flex items-center justify-between gap-3 pb-4 border-b border-[#E3EAE4] dark:border-[#2A362F]">
            <div className="flex items-center gap-3 min-w-0">
              <div className="w-9 h-9 rounded-full bg-[#E5F4DE] dark:bg-[#1E3317] text-[#457A20] dark:text-[#A3E635] flex items-center justify-center shrink-0">
                <Server className="w-4 h-4" />
              </div>
              <div className="min-w-0">
                <div className="text-sm font-semibold text-[#142217] dark:text-[#EEF4EF]">
                  Cloud Broker
                </div>
                <div className="text-xs text-[#6C796F] dark:text-[#98A69B] font-mono truncate">
                  {state.cloudMqtt?.brokerUrl || 'Not configured'}
                </div>
              </div>
            </div>
            <button
              type="button"
              onClick={onOpenMqttConnect}
              className="px-3.5 py-2 rounded-full bg-[#142217] dark:bg-[#A3E635] text-white dark:text-[#14260D] text-xs font-semibold shrink-0"
            >
              Configure
            </button>
          </div>

          <div className="space-y-2.5">
            {state.cores.length === 0 ? (
              <div className="rounded-2xl bg-[#F4F7F4] dark:bg-[#1E2822] px-4 py-3 flex items-center justify-between gap-2 text-xs text-[#6C796F] dark:text-[#98A69B]">
                <span>No Core nodes saved yet.</span>
                <button
                  type="button"
                  onClick={onAddCore}
                  className="px-3 py-1.5 rounded-full bg-[#A3E635] text-[#14260D] font-semibold"
                >
                  Add Core
                </button>
              </div>
            ) : (
              state.cores.map((core) => (
                <div key={core.id} className="flex flex-wrap sm:flex-nowrap items-start sm:items-center justify-between gap-2.5">
                  <div className="flex items-center gap-3 min-w-0 flex-1">
                    <div className="w-9 h-9 rounded-full bg-[#E5F4DE] dark:bg-[#1E3317] text-[#457A20] dark:text-[#A3E635] flex items-center justify-center shrink-0">
                      <Server className="w-4 h-4" />
                    </div>
                    <div className="min-w-0">
                      <div className="text-sm font-semibold text-[#142217] dark:text-[#EEF4EF] truncate">
                        {core.name} · {core.deviceCount}
                      </div>
                      <div className="text-xs text-[#6C796F] dark:text-[#98A69B] font-mono truncate">
                        {core.transportMode === 'hybrid'
                          ? 'Direct + MQTTS'
                          : core.transportMode === 'cloud-mqtt'
                            ? 'Cloud MQTTS'
                            : 'Direct Core'}{' '}
                        · {core.status}
                        {core.urlDisplay ? ` · ${core.urlDisplay}` : ''}
                      </div>
                      {core.status === 'connected' && (
                        <div className="text-[10px] text-[#556358] dark:text-[#98A69B] font-mono truncate mt-0.5">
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
                        className="w-8 h-8 rounded-full bg-[#EFF4F0] dark:bg-[#232F28] text-[#142217] dark:text-[#EEF4EF] flex items-center justify-center"
                      >
                        <RefreshCw className="w-3.5 h-3.5" />
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => onOpenCoreConnect(core.id)}
                      className="px-3.5 py-2 rounded-full bg-[#142217] dark:bg-[#A3E635] text-white dark:text-[#14260D] text-xs font-semibold"
                    >
                      Configure
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        if (window.confirm(`Remove ${core.name}?`)) onRemoveCore(core.id);
                      }}
                      aria-label={`Remove ${core.name}`}
                      className="w-8 h-8 rounded-full bg-[#FDE8E4] dark:bg-[#3B1B16] text-[#C94127] dark:text-[#FCA5A5] flex items-center justify-center"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              ))
            )}
          </div>
        </section>
      </div>

      <CoreInstallerCard />
    </div>
  );
};
