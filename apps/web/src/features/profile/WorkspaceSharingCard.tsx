import React, { useCallback, useEffect, useRef, useState } from 'react';
import { AlertTriangle, Check, Copy, MailPlus, RefreshCw, RotateCcw, Shield, Trash2, UserPlus, Users } from 'lucide-react';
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
  const [role, setRole] = useState<WorkspaceAccessRole | null>(null);
  const [loadingMembers, setLoadingMembers] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [inviteEmail, setInviteEmail] = useState('');
  const [acceptToken, setAcceptToken] = useState('');
  const [actionMode, setActionMode] = useState<'none' | 'invite' | 'join'>('none');
  const [issuedToken, setIssuedToken] = useState<string | null>(null);
  const [copiedToken, setCopiedToken] = useState(false);
  const [busy, setBusy] = useState(false);
  const workspaceGenRef = useRef(0);
  const fetchSeqRef = useRef(0);

  const loadMembers = useCallback(async () => {
    const gen = workspaceGenRef.current;
    const fetchSeq = ++fetchSeqRef.current;
    setLoadingMembers(true);
    setLoadError(null);
    try {
      const data = await fetchWorkspaceMembersRequest(token, activeWorkspaceId);
      if (gen !== workspaceGenRef.current || fetchSeq !== fetchSeqRef.current) return;
      setMembers(data.members);
      setInvitations(data.invitations);
      setRole(data.role);
    } catch (err) {
      if (gen !== workspaceGenRef.current || fetchSeq !== fetchSeqRef.current) return;
      setMembers([]);
      setInvitations([]);
      setRole(null);
      const msg = err instanceof Error ? err.message : 'Failed to load members.';
      setLoadError(msg);
      onNotifyError('Workspace members', msg);
    } finally {
      if (gen === workspaceGenRef.current && fetchSeq === fetchSeqRef.current) {
        setLoadingMembers(false);
      }
    }
  }, [token, activeWorkspaceId, onNotifyError]);

  // Fail-closed reset on workspace switch: clear previous workspace state, tokens, and verified role,
  // and invalidate any in-flight mutations or membership fetches.
  useEffect(() => {
    workspaceGenRef.current += 1;
    setMembers([]);
    setInvitations([]);
    setRole(null);
    setIssuedToken(null);
    setInviteEmail('');
    setAcceptToken('');
    setActionMode('none');
    setBusy(false);
    setLoadError(null);
    void loadMembers();
  }, [activeWorkspaceId, loadMembers]);

  const handleInvite = async (e: React.FormEvent) => {
    e.preventDefault();
    const clean = inviteEmail.trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(clean)) {
      onNotifyError('Invalid email', 'Enter a valid collaborator email address.');
      return;
    }
    const gen = workspaceGenRef.current;
    const targetWorkspaceId = activeWorkspaceId;
    setBusy(true);
    try {
      const res = await createWorkspaceInvitationRequest(token, targetWorkspaceId, clean);
      if (gen !== workspaceGenRef.current) return;
      setIssuedToken(res.inviteToken);
      setInviteEmail('');
      await loadMembers();
    } catch (err) {
      if (gen !== workspaceGenRef.current) return;
      onNotifyError('Invite failed', err instanceof Error ? err.message : 'Could not create invitation.');
    } finally {
      if (gen === workspaceGenRef.current) setBusy(false);
    }
  };

  const handleAccept = async (e: React.FormEvent) => {
    e.preventDefault();
    const clean = acceptToken.trim();
    if (!clean) return;
    const gen = workspaceGenRef.current;
    setBusy(true);
    try {
      const res = await acceptWorkspaceInvitationRequest(token, clean);
      if (gen !== workspaceGenRef.current) return;
      setAcceptToken('');
      await onRefreshWorkspaces();
      if (gen !== workspaceGenRef.current) return;
      onSwitchWorkspace(res.workspaceId);
    } catch (err) {
      if (gen !== workspaceGenRef.current) return;
      onNotifyError('Accept failed', err instanceof Error ? err.message : 'Invalid or expired invitation.');
    } finally {
      if (gen === workspaceGenRef.current) setBusy(false);
    }
  };

  const handleRevokeInvite = async (invitationId: string) => {
    const gen = workspaceGenRef.current;
    const targetWorkspaceId = activeWorkspaceId;
    setBusy(true);
    try {
      await revokeWorkspaceInvitationRequest(token, targetWorkspaceId, invitationId);
      if (gen !== workspaceGenRef.current) return;
      await loadMembers();
    } catch (err) {
      if (gen !== workspaceGenRef.current) return;
      onNotifyError('Revoke failed', err instanceof Error ? err.message : 'Could not revoke invitation.');
    } finally {
      if (gen === workspaceGenRef.current) setBusy(false);
    }
  };

  const handleRemoveCollaborator = async (memberUserId: string, name: string) => {
    if (!window.confirm(`Revoke workspace access for ${name}?`)) return;
    const gen = workspaceGenRef.current;
    const targetWorkspaceId = activeWorkspaceId;
    setBusy(true);
    try {
      await removeWorkspaceCollaboratorRequest(token, targetWorkspaceId, memberUserId);
      if (gen !== workspaceGenRef.current) return;
      await loadMembers();
    } catch (err) {
      if (gen !== workspaceGenRef.current) return;
      onNotifyError('Remove failed', err instanceof Error ? err.message : 'Could not remove collaborator.');
    } finally {
      if (gen === workspaceGenRef.current) setBusy(false);
    }
  };

  const handleLeaveWorkspace = async () => {
    if (!window.confirm('Leave this shared workspace?')) return;
    const gen = workspaceGenRef.current;
    const targetWorkspaceId = activeWorkspaceId;
    setBusy(true);
    try {
      await leaveWorkspaceRequest(token, targetWorkspaceId);
      if (gen !== workspaceGenRef.current) return;
      const personalId = workspaces.find((w) => w.role === 'owner')?.id;
      await onRefreshWorkspaces();
      if (gen !== workspaceGenRef.current) return;
      if (personalId && personalId !== targetWorkspaceId) {
        onSwitchWorkspace(personalId);
      }
    } catch (err) {
      if (gen !== workspaceGenRef.current) return;
      onNotifyError('Leave failed', err instanceof Error ? err.message : 'Could not leave workspace.');
    } finally {
      if (gen === workspaceGenRef.current) setBusy(false);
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

      {/* Compact Invite & Join Action Bar */}
      <div className="space-y-2.5 pt-2 border-t border-border">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="text-xs font-semibold text-ink-muted">
            Collaboration
            {pendingInvitations.length > 0 && (
              <span className="ml-2 px-2 py-0.5 rounded-full bg-info-bg text-info text-[10px] font-semibold">
                {pendingInvitations.length} pending
              </span>
            )}
          </div>
          <div className="flex items-center gap-1.5">
            {role === 'owner' && (
              <button
                type="button"
                onClick={() => setActionMode((m) => (m === 'invite' ? 'none' : 'invite'))}
                className={`px-3 py-1.5 rounded-full text-xs font-semibold inline-flex items-center gap-1.5 border transition-colors ${
                  actionMode === 'invite'
                    ? 'bg-selected text-accent border-selected-border'
                    : 'bg-primary hover:bg-primary-hover text-on-primary border-transparent'
                }`}
              >
                <MailPlus className="w-3.5 h-3.5" /> Invite
              </button>
            )}
            <button
              type="button"
              onClick={() => setActionMode((m) => (m === 'join' ? 'none' : 'join'))}
              className={`px-3 py-1.5 rounded-full text-xs font-semibold inline-flex items-center gap-1.5 border transition-colors ${
                actionMode === 'join'
                  ? 'bg-selected text-accent border-selected-border'
                  : 'bg-secondary hover:bg-secondary-hover text-ink border-border'
              }`}
            >
              <UserPlus className="w-3.5 h-3.5" /> Join via Token
            </button>
          </div>
        </div>

        {actionMode === 'join' && (
          <form onSubmit={handleAccept} className="flex flex-wrap sm:flex-nowrap gap-2">
            <input
              type="text"
              aria-label="Invitation token"
              value={acceptToken}
              onChange={(e) => setAcceptToken(e.target.value)}
              placeholder="Paste invitation token…"
              className="flex-1 min-w-[180px] px-3.5 py-2 rounded-full bg-secondary border border-border text-xs text-ink"
            />
            <button
              type="submit"
              disabled={busy || !acceptToken.trim()}
              className="px-4 py-2 rounded-full bg-primary hover:bg-primary-hover disabled:opacity-50 text-on-primary text-xs font-semibold shrink-0"
            >
              Join Workspace
            </button>
          </form>
        )}

        {role === 'owner' && actionMode === 'invite' && (
          <form onSubmit={handleInvite} className="flex flex-wrap sm:flex-nowrap gap-2">
            <input
              id="invite-email"
              type="email"
              aria-label="Collaborator email"
              value={inviteEmail}
              onChange={(e) => setInviteEmail(e.target.value)}
              placeholder="collaborator@example.com"
              className="flex-1 min-w-[180px] px-3.5 py-2 rounded-full bg-secondary border border-border text-xs text-ink"
            />
            <button
              type="submit"
              disabled={busy}
              className="px-4 py-2 rounded-full bg-primary hover:bg-primary-hover disabled:opacity-50 text-on-primary text-xs font-semibold inline-flex items-center gap-1.5 shrink-0"
            >
              <MailPlus className="w-3.5 h-3.5" /> Send Invite
            </button>
          </form>
        )}

        {role === 'owner' && issuedToken && (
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

        {role === 'owner' && pendingActiveInvites.length > 0 && (
          <div className="space-y-1.5 pt-1">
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
        {loadError ? (
          <div className="rounded-xl border border-error-border bg-error-bg px-3 py-2 text-xs text-error">
            {loadError}
          </div>
        ) : loadingMembers && members.length === 0 ? (
          <div className="py-2 text-xs text-ink-muted">Verifying workspace membership…</div>
        ) : (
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
        )}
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
