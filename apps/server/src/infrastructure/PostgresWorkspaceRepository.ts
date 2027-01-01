import type { AppState, WorkspaceAccessRole, WorkspaceMemberInfo, WorkspaceSummary } from '@ruangkit/contracts';
import type { IWorkspaceRepository, StoredWorkspaceInvitation } from '../domain/ports.ts';
import type { PostgresDatabase } from './PostgresDatabase.ts';

export class PostgresWorkspaceRepository implements IWorkspaceRepository {
  constructor(private readonly db: PostgresDatabase) {}

  private validateState(raw: unknown, userId: string): AppState {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      throw new Error(`Corrupt workspace state for user ${userId}: expected JSON object`);
    }
    const obj = raw as Record<string, unknown>;
    if (!Array.isArray(obj.homes) || !Array.isArray(obj.rooms) || !Array.isArray(obj.devices)) {
      throw new Error(`Corrupt workspace state for user ${userId}: missing required arrays`);
    }
    return raw as AppState;
  }

  async get(userId: string): Promise<AppState | undefined> {
    const res = await this.db.query<{ state_json: unknown }>(
      'SELECT state_json FROM workspaces WHERE user_id = $1',
      [userId]
    );
    const row = res.rows[0];
    if (!row) return undefined;
    return this.validateState(row.state_json, userId);
  }

  async set(userId: string, state: AppState): Promise<void> {
    await this.db.query(
      `INSERT INTO workspaces (user_id, state_json, updated_at)
       VALUES ($1, $2::jsonb, NOW())
       ON CONFLICT (user_id) DO UPDATE SET
         state_json = EXCLUDED.state_json,
         updated_at = NOW()`,
      [userId, JSON.stringify(state)]
    );
  }

  async entries(): Promise<Array<{ userId: string; state: AppState }>> {
    const res = await this.db.query<{ user_id: string; state_json: unknown }>(
      'SELECT user_id, state_json FROM workspaces'
    );
    const out: Array<{ userId: string; state: AppState }> = [];
    for (const row of res.rows) {
      try {
        out.push({ userId: row.user_id, state: this.validateState(row.state_json, row.user_id) });
      } catch (err) {
        console.error(
          `Skipping corrupt workspace row for user ${row.user_id}:`,
          err instanceof Error ? err.message : String(err)
        );
      }
    }
    return out;
  }

  async ensureOwnerMembership(workspaceId: string, ownerUserId: string, name = 'Personal Workspace'): Promise<void> {
    await this.db.query("UPDATE workspaces SET name = COALESCE(NULLIF(name, ''), $2) WHERE user_id = $1", [
      workspaceId,
      name,
    ]);
    await this.db.query(
      `INSERT INTO workspace_members (workspace_id, user_id, role)
       VALUES ($1, $2, 'owner')
       ON CONFLICT (workspace_id, user_id) DO NOTHING`,
      [workspaceId, ownerUserId]
    );
  }

  async listWorkspacesForUser(userId: string): Promise<WorkspaceSummary[]> {
    const res = await this.db.query<{
      id: string;
      name: string;
      role: WorkspaceAccessRole;
      owner_user_id: string;
    }>(
      `SELECT w.user_id AS id, w.name, wm.role, w.user_id AS owner_user_id
       FROM workspace_members wm
       JOIN workspaces w ON w.user_id = wm.workspace_id
       WHERE wm.user_id = $1
       ORDER BY (wm.role = 'owner') DESC, wm.joined_at ASC`,
      [userId]
    );
    return res.rows.map((r) => ({ id: r.id, name: r.name, role: r.role, ownerUserId: r.owner_user_id }));
  }

  async getMemberRole(workspaceId: string, userId: string): Promise<WorkspaceAccessRole | null> {
    const res = await this.db.query<{ role: WorkspaceAccessRole }>(
      'SELECT role FROM workspace_members WHERE workspace_id = $1 AND user_id = $2',
      [workspaceId, userId]
    );
    return res.rows[0]?.role ?? null;
  }

  async listMembers(workspaceId: string): Promise<WorkspaceMemberInfo[]> {
    const res = await this.db.query<{
      user_id: string;
      name: string;
      email: string;
      role: WorkspaceAccessRole;
      joined_at: Date;
    }>(
      `SELECT wm.user_id, u.name, u.email, wm.role, wm.joined_at
       FROM workspace_members wm
       JOIN users u ON u.id = wm.user_id
       WHERE wm.workspace_id = $1
       ORDER BY (wm.role = 'owner') DESC, wm.joined_at ASC`,
      [workspaceId]
    );
    return res.rows.map((r) => ({
      userId: r.user_id,
      name: r.name,
      email: r.email,
      role: r.role,
      joinedAt: r.joined_at.toISOString(),
    }));
  }

  async removeCollaborator(workspaceId: string, userId: string): Promise<boolean> {
    const res = await this.db.query(
      "DELETE FROM workspace_members WHERE workspace_id = $1 AND user_id = $2 AND role = 'collaborator'",
      [workspaceId, userId]
    );
    return (res.rowCount ?? 0) > 0;
  }

  async createInvitation(
    invite: Omit<StoredWorkspaceInvitation, 'createdAt' | 'acceptedAt' | 'acceptedByUserId' | 'revokedAt'>
  ): Promise<StoredWorkspaceInvitation> {
    const res = await this.db.query<{
      id: string;
      workspace_id: string;
      invited_by_user_id: string;
      recipient_email: string;
      token_hash: string;
      created_at: Date;
      expires_at: Date;
    }>(
      `INSERT INTO workspace_invitations (id, workspace_id, invited_by_user_id, recipient_email, token_hash, expires_at)
       VALUES ($1, $2, $3, $4, $5, $6)
       RETURNING id, workspace_id, invited_by_user_id, recipient_email, token_hash, created_at, expires_at`,
      [invite.id, invite.workspaceId, invite.invitedByUserId, invite.recipientEmail.trim().toLowerCase(), invite.tokenHash, invite.expiresAt]
    );
    const r = res.rows[0];
    return {
      id: r.id,
      workspaceId: r.workspace_id,
      invitedByUserId: r.invited_by_user_id,
      recipientEmail: r.recipient_email,
      tokenHash: r.token_hash,
      createdAt: r.created_at.toISOString(),
      expiresAt: r.expires_at.toISOString(),
      acceptedAt: null,
      acceptedByUserId: null,
      revokedAt: null,
    };
  }

  async listInvitationsForWorkspace(workspaceId: string): Promise<StoredWorkspaceInvitation[]> {
    const res = await this.db.query<{
      id: string;
      workspace_id: string;
      invited_by_user_id: string;
      recipient_email: string;
      token_hash: string;
      created_at: Date;
      expires_at: Date;
      accepted_at: Date | null;
      accepted_by_user_id: string | null;
      revoked_at: Date | null;
    }>(
      `SELECT id, workspace_id, invited_by_user_id, recipient_email, token_hash, created_at, expires_at, accepted_at, accepted_by_user_id, revoked_at
       FROM workspace_invitations WHERE workspace_id = $1 ORDER BY created_at DESC`,
      [workspaceId]
    );
    return res.rows.map((r) => ({
      id: r.id,
      workspaceId: r.workspace_id,
      invitedByUserId: r.invited_by_user_id,
      recipientEmail: r.recipient_email,
      tokenHash: r.token_hash,
      createdAt: r.created_at.toISOString(),
      expiresAt: r.expires_at.toISOString(),
      acceptedAt: r.accepted_at ? r.accepted_at.toISOString() : null,
      acceptedByUserId: r.accepted_by_user_id,
      revokedAt: r.revoked_at ? r.revoked_at.toISOString() : null,
    }));
  }

  async listPendingInvitationsForEmail(email: string, nowIso: string): Promise<StoredWorkspaceInvitation[]> {
    const res = await this.db.query<{
      id: string;
      workspace_id: string;
      workspace_name: string;
      invited_by_user_id: string;
      recipient_email: string;
      token_hash: string;
      created_at: Date;
      expires_at: Date;
    }>(
      `SELECT wi.id, wi.workspace_id, w.name AS workspace_name, wi.invited_by_user_id, wi.recipient_email, wi.token_hash, wi.created_at, wi.expires_at
       FROM workspace_invitations wi
       JOIN workspaces w ON w.user_id = wi.workspace_id
       WHERE lower(wi.recipient_email) = $1 AND wi.accepted_at IS NULL AND wi.revoked_at IS NULL AND wi.expires_at > $2
       ORDER BY wi.created_at DESC`,
      [email.trim().toLowerCase(), nowIso]
    );
    return res.rows.map((r) => ({
      id: r.id,
      workspaceId: r.workspace_id,
      workspaceName: r.workspace_name,
      invitedByUserId: r.invited_by_user_id,
      recipientEmail: r.recipient_email,
      tokenHash: r.token_hash,
      createdAt: r.created_at.toISOString(),
      expiresAt: r.expires_at.toISOString(),
      acceptedAt: null,
      acceptedByUserId: null,
      revokedAt: null,
    }));
  }

  async acceptInvitationByTokenHash(
    tokenHash: string,
    actorUserId: string,
    actorEmail: string,
    nowIso: string
  ): Promise<{ workspaceId: string } | null> {
    return this.db.withTransaction(async (client) => {
      const res = await client.query<{ id: string; workspace_id: string }>(
        `UPDATE workspace_invitations
         SET accepted_at = $4, accepted_by_user_id = $2
         WHERE token_hash = $1
           AND lower(recipient_email) = $3
           AND accepted_at IS NULL
           AND revoked_at IS NULL
           AND expires_at > $4
         RETURNING id, workspace_id`,
        [tokenHash, actorUserId, actorEmail.trim().toLowerCase(), nowIso]
      );
      const row = res.rows[0];
      if (!row) return null;
      await client.query(
        `INSERT INTO workspace_members (workspace_id, user_id, role)
         VALUES ($1, $2, 'collaborator')
         ON CONFLICT (workspace_id, user_id) DO NOTHING`,
        [row.workspace_id, actorUserId]
      );
      return { workspaceId: row.workspace_id };
    });
  }

  async revokeInvitation(workspaceId: string, invitationId: string, nowIso: string): Promise<boolean> {
    const res = await this.db.query(
      `UPDATE workspace_invitations
       SET revoked_at = $3
       WHERE id = $1 AND workspace_id = $2 AND accepted_at IS NULL AND revoked_at IS NULL`,
      [invitationId, workspaceId, nowIso]
    );
    return (res.rowCount ?? 0) > 0;
  }
}
