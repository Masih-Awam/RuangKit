import React, { useCallback, useEffect, useState } from 'react';
import { AlertTriangle, Check, Copy, MailPlus, RefreshCw, RotateCcw, Shield, Trash2, Users } from 'lucide-react';
import type {
  WorkspaceAccessRole,
  WorkspaceInvitationInfo,
  WorkspaceMemberInfo,
  WorkspaceSummary,
} from '@ruangkit/contracts';
import {
  acceptWorkspaceInvitationRequest,
  createWorkspaceInvitationRequest,
  fetchWorkspaceMembersRequest,
  leaveWorkspaceRequest,
  removeWorkspaceCollaboratorRequest,
  revokeWorkspaceInvitationRequest,
} from '../../shared/infrastructure/authClient.ts';

interface WorkspaceSharingCardProps {
  token: string;
  workspaces: WorkspaceSummary[];
  activeWorkspaceId: string;
  pendingInvitations: WorkspaceInvitationInfo[];
  onSwitchWorkspace: (workspaceId: string) => void;
  onRefreshWorkspaces: () => Promise<void>;
  onResetWorkspace?: () => void;
  onNotifyError: (title: string, message?: string) => void;
}

export const WorkspaceSharingCard: React.FC<WorkspaceSharingCardProps> = ({
  token,
  workspaces,
  activeWorkspaceId,
  pendingInvitations,
  onSwitchWorkspace,
  onRefreshWorkspaces,
  onResetWorkspace,
  onNotifyError,
}) => {
  const [members, setMembers] = useState<WorkspaceMemberInfo[]>([]);
  const [invitations, setInvitations] = useState<WorkspaceInvitationInfo[]>([]);
  const [role, setRole] = useState<WorkspaceAccessRole>('owner');
  const [inviteEmail, setInviteEmail] = useState('');
  const [acceptToken, setAcceptToken] = useState('');
  const [issuedToken, setIssuedToken] = useState<string | null>(null);
  const [copiedToken, setCopiedToken] = useState(false);
  const [busy, setBusy] = useState(false);

  const loadMembers = useCallback(async () => {
    try {
      const data = await fetchWorkspaceMembersRequest(token, activeWorkspaceId);
      setMembers(data.members);
      setInvitations(data.invitations);
      setRole(data.role);
    } catch (err) {
      onNotifyError('Workspace members', err instanceof Error ? err.message : 'Failed to load members.');
    }
  }, [token, activeWorkspaceId, onNotifyError]);

  useEffect(() => {
    void loadMembers();
  }, [loadMembers]);

  const handleInvite = async (e: React.FormEvent) => {
    e.preventDefault();
    const clean = inviteEmail.trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(clean)) {
      onNotifyError('Invalid email', 'Enter a valid collaborator email address.');
      return;
    }
    setBusy(true);
    try {
      const res = await createWorkspaceInvitationRequest(token, activeWorkspaceId, clean);
      setIssuedToken(res.inviteToken);
      setInviteEmail('');
      await loadMembers();
    } catch (err) {
      onNotifyError('Invite failed', err instanceof Error ? err.message : 'Could not create invitation.');
    } finally {
      setBusy(false);
    }
  };

  const handleAccept = async (e: React.FormEvent) => {
    e.preventDefault();
    const clean = acceptToken.trim();
    if (!clean) return;
    setBusy(true);
    try {
      const res = await acceptWorkspaceInvitationRequest(token, clean);
      setAcceptToken('');
      await onRefreshWorkspaces();
      onSwitchWorkspace(res.workspaceId);
    } catch (err) {
      onNotifyError('Accept failed', err instanceof Error ? err.message : 'Invalid or expired invitation.');
    } finally {
      setBusy(false);
    }
  };

  const handleRevokeInvite = async (invitationId: string) => {
    setBusy(true);
    try {
      await revokeWorkspaceInvitationRequest(token, activeWorkspaceId, invitationId);
      await loadMembers();
    } catch (err) {
      onNotifyError('Revoke failed', err instanceof Error ? err.message : 'Could not revoke invitation.');
    } finally {
      setBusy(false);
    }
  };

  const handleRemoveCollaborator = async (memberUserId: string, name: string) => {
    if (!window.confirm(`Revoke workspace access for ${name}?`)) return;
    setBusy(true);
    try {
      await removeWorkspaceCollaboratorRequest(token, activeWorkspaceId, memberUserId);
      await loadMembers();
    } catch (err) {
      onNotifyError('Remove failed', err instanceof Error ? err.message : 'Could not remove collaborator.');
    } finally {
      setBusy(false);
    }
  };

  const handleLeaveWorkspace = async () => {
    if (!window.confirm('Leave this shared workspace?')) return;
    setBusy(true);
    try {
      await leaveWorkspaceRequest(token, activeWorkspaceId);
      const personalId = workspaces.find((w) => w.role === 'owner')?.id;
      await onRefreshWorkspaces();
      if (personalId && personalId !== activeWorkspaceId) {
        onSwitchWorkspace(personalId);
      }
    } catch (err) {
      onNotifyError('Leave failed', err instanceof Error ? err.message : 'Could not leave workspace.');
    } finally {
      setBusy(false);
    }
  };

  const copyToken = async () => {
    if (!issuedToken) return;
    try {
      await navigator.clipboard.writeText(issuedToken);
      setCopiedToken(true);
      window.setTimeout(() => setCopiedToken(false), 2000);
    } catch {
      // Clipboard unavailable
    }
  };

  const pendingActiveInvites = invitations.filter((i) => !i.acceptedAt && !i.revokedAt);

  return (
    <section className="rk-card p-5 space-y-5">
      <div className="flex items-center justify-between gap-3 flex-wrap">
        <div className="flex items-center gap-2">
          <Users className="w-4 h-4 text-primary" />
          <h2 className="text-base font-bold text-ink">Workspaces &amp; Collaboration</h2>
        </div>
        <button
          type="button"
          onClick={() => {
            void onRefreshWorkspaces();
            void loadMembers();
          }}
          className="px-3 py-1.5 rounded-full bg-secondary hover:bg-selected text-xs font-semibold text-ink inline-flex items-center gap-1.5"
        >
          <RefreshCw className="w-3.5 h-3.5" /> Refresh
        </button>
      </div>

      {/* Workspace Switcher */}
      <div className="space-y-2">
        <label htmlFor="workspace-switcher" className="block text-xs font-semibold text-ink-muted">
          Active Workspace
        </label>
        <div className="flex flex-wrap gap-2">
          {workspaces.map((ws) => {
            const active = ws.id === activeWorkspaceId;
            return (
              <button
                key={ws.id}
                type="button"
                onClick={() => onSwitchWorkspace(ws.id)}
                className={`px-3.5 py-2 rounded-full text-xs font-semibold border transition-colors inline-flex items-center gap-2 ${
                  active
                    ? 'bg-selected text-ink border-selected-border shadow-xs'
                    : 'bg-surface text-ink-muted border-border hover:text-ink'
                }`}
              >
                <span>{ws.name}</span>
                <span className="px-1.5 py-0.5 rounded-full bg-secondary text-[10px] uppercase">
                  {ws.role}
                </span>
              </button>
            );
          })}
        </div>
      </div>

      {/* Accept Invitation */}
      <form onSubmit={handleAccept} className="space-y-2 pt-2 border-t border-border">
        <div className="text-xs font-semibold text-ink">Accept Workspace Invitation</div>
        {pendingInvitations.length > 0 && (
          <p className="text-xs text-ink-muted">
            You have {pendingInvitations.length} pending invitation(s) for this email. Paste the invite token shared by the workspace owner:
          </p>
        )}
        <div className="flex gap-2">
          <input
            type="text"
            value={acceptToken}
            onChange={(e) => setAcceptToken(e.target.value)}
            placeholder="Paste invitation token…"
            className="flex-1 px-3.5 py-2 rounded-full bg-secondary border border-border text-xs text-ink"
          />
          <button
            type="submit"
            disabled={busy || !acceptToken.trim()}
            className="px-4 py-2 rounded-full bg-primary hover:bg-primary-hover disabled:opacity-50 text-on-primary text-xs font-semibold"
          >
            Join Workspace
          </button>
        </div>
      </form>

      {/* Owner Invitation & Collaborator Management */}
      {role === 'owner' && (
        <div className="space-y-3 pt-2 border-t border-border">
          <form onSubmit={handleInvite} className="space-y-2">
            <label htmlFor="invite-email" className="block text-xs font-semibold text-ink">
              Invite Collaborator by Email
            </label>
            <div className="flex gap-2">
              <input
                id="invite-email"
                type="email"
                value={inviteEmail}
                onChange={(e) => setInviteEmail(e.target.value)}
                placeholder="collaborator@example.com"
                className="flex-1 px-3.5 py-2 rounded-full bg-secondary border border-border text-xs text-ink"
              />
              <button
                type="submit"
                disabled={busy}
                className="px-4 py-2 rounded-full bg-primary hover:bg-primary-hover disabled:opacity-50 text-on-primary text-xs font-semibold inline-flex items-center gap-1.5"
              >
                <MailPlus className="w-3.5 h-3.5" /> Invite
              </button>
            </div>
          </form>

          {issuedToken && (
            <div className="p-3 rounded-[14px] bg-secondary border border-border space-y-1.5">
              <div className="text-xs font-semibold text-ink">One-time invitation token (share privately):</div>
              <div className="flex items-center gap-2">
                <code className="flex-1 text-xs font-mono text-ink break-all select-all">{issuedToken}</code>
                <button
                  type="button"
                  onClick={() => void copyToken()}
                  className="px-3 py-1 rounded-full bg-surface border border-border text-xs font-semibold text-ink inline-flex items-center gap-1"
                >
                  {copiedToken ? <Check className="w-3 h-3 text-success" /> : <Copy className="w-3 h-3" />}
                  {copiedToken ? 'Copied' : 'Copy'}
                </button>
              </div>
            </div>
          )}

          {pendingActiveInvites.length > 0 && (
            <div className="space-y-1.5">
              <div className="text-xs font-semibold text-ink-muted">Pending Invitations</div>
              <div className="divide-y divide-border">
                {pendingActiveInvites.map((inv) => (
                  <div key={inv.id} className="py-2 flex items-center justify-between gap-2 text-xs">
                    <span className="text-ink truncate">{inv.recipientEmail}</span>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void handleRevokeInvite(inv.id)}
                      className="text-ink-subtle hover:text-error font-semibold shrink-0"
                    >
                      Revoke
                    </button>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      )}

      {/* Active Workspace Members */}
      <div className="space-y-1.5 pt-2 border-t border-border">
        <div className="flex items-center justify-between gap-2">
          <div className="text-xs font-semibold text-ink-muted">Workspace Members</div>
          {role === 'collaborator' && (
            <button
              type="button"
              disabled={busy}
              onClick={() => void handleLeaveWorkspace()}
              className="px-3 py-1 rounded-full bg-secondary hover:bg-selected text-xs font-semibold text-error"
            >
              Leave Workspace
            </button>
          )}
        </div>
        <div className="divide-y divide-border">
          {members.map((m) => (
            <div key={m.userId} className="py-2 flex items-center justify-between gap-3">
              <div className="min-w-0">
                <div className="text-xs font-semibold text-ink truncate">{m.name}</div>
                <div className="text-[11px] text-ink-muted truncate">{m.email}</div>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <span className="px-2 py-0.5 rounded-full bg-secondary text-[11px] font-semibold text-ink-muted inline-flex items-center gap-1">
                  {m.role === 'owner' && <Shield className="w-3 h-3 text-primary" />}
                  {m.role}
                </span>
                {role === 'owner' && m.role === 'collaborator' && (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void handleRemoveCollaborator(m.userId, m.name)}
                    aria-label={`Remove ${m.name}`}
                    className="w-7 h-7 rounded-full text-ink-subtle hover:text-error flex items-center justify-center"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>
            </div>
          ))}
        </div>
      </div>

      {role === 'owner' && onResetWorkspace && (
        <div className="pt-3 border-t border-error-border/60">
          <div className="rounded-2xl border border-error-border bg-error-bg/50 p-4 flex flex-wrap items-center justify-between gap-3">
            <div className="min-w-0 flex-1 space-y-0.5">
              <div className="flex items-center gap-1.5 text-xs font-bold text-error">
                <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                Danger Zone
              </div>
              <p className="text-xs text-ink-muted">
                Reset only this active workspace&apos;s devices, rooms, groups, and automations. Your Nexus account and other workspaces are unaffected.
              </p>
            </div>
            <button
              type="button"
              onClick={() => {
                if (
                  window.confirm(
                    'Reset this active workspace? This permanently removes its devices, rooms, groups, and automations. Other workspaces and your Nexus account will not be affected.'
                  )
                ) {
                  onResetWorkspace();
                }
              }}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-full bg-error-solid text-on-error text-xs font-semibold shrink-0"
            >
              <RotateCcw className="w-3.5 h-3.5" /> Reset Workspace
            </button>
          </div>
        </div>
      )}
    </section>
  );
};
