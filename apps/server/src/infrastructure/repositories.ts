import type { DatabaseSync } from 'node:sqlite';
import { SecretStore } from './SecretStore.ts';
import { AppError } from '../domain/errors.ts';
import { nowIso } from '@ruangkit/contracts';
import type { AppState, CoreLogEntry, CoreLogLevel, CoreLogModule } from '@ruangkit/contracts';
import type {
  ICloudMqttRepository,
  ICoreRepository,
  ISessionRepository,
  IUserRepository,
  IWorkspaceRepository,
  StoredCloudMqttConfig,
  StoredCoreRecord,
  StoredSessionRecord,
  StoredUserRecord,
} from '../domain/ports.ts';

export class SqliteUserRepository implements IUserRepository {
  private readonly db: DatabaseSync;

  constructor(db: DatabaseSync) {
    this.db = db;
  }

  async findByEmail(email: string): Promise<StoredUserRecord | undefined> {
    const row = this.db
      .prepare('SELECT id, name, email, password_hash, role FROM users WHERE lower(email) = ? LIMIT 1')
      .get(email.toLowerCase()) as
      | { id: string; name: string; email: string; password_hash: string; role: StoredUserRecord['role'] }
      | undefined;

    if (!row) return undefined;
    return {
      id: row.id,
      name: row.name,
      email: row.email,
      passwordHash: row.password_hash,
      role: row.role,
    };
  }

  async findById(id: string): Promise<StoredUserRecord | undefined> {
    const row = this.db
      .prepare('SELECT id, name, email, password_hash, role FROM users WHERE id = ? LIMIT 1')
      .get(id) as
      | { id: string; name: string; email: string; password_hash: string | null; role: StoredUserRecord['role'] }
      | undefined;

    if (!row) return undefined;
    return {
      id: row.id,
      name: row.name,
      email: row.email,
      passwordHash: row.password_hash ?? '',
      role: row.role,
    };
  }

  async findByIdentity(providerIss: string, providerSub: string): Promise<StoredUserRecord | undefined> {
    const row = this.db
      .prepare(
        `SELECT u.id, u.name, u.email, u.password_hash, u.role
         FROM user_identities ui
         JOIN users u ON u.id = ui.user_id
         WHERE ui.provider_iss = ? AND ui.provider_sub = ? LIMIT 1`
      )
      .get(providerIss, providerSub) as
      | { id: string; name: string; email: string; password_hash: string | null; role: StoredUserRecord['role'] }
      | undefined;
    if (!row) return undefined;
    return {
      id: row.id,
      name: row.name,
      email: row.email,
      passwordHash: row.password_hash ?? '',
      role: row.role,
    };
  }

  async linkIdentity(providerIss: string, providerSub: string, userId: string): Promise<void> {
    this.db
      .prepare(
        `INSERT INTO user_identities (provider_iss, provider_sub, user_id, created_at)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(provider_iss, provider_sub) DO NOTHING`
      )
      .run(providerIss, providerSub, userId, nowIso());
  }

  async hasAdministrator(): Promise<boolean> {
    return Boolean(this.db.prepare("SELECT 1 FROM users WHERE role = 'Administrator' LIMIT 1").get());
  }

  async createAdministratorIfNone(user: StoredUserRecord): Promise<boolean> {
    const result = this.db
      .prepare(
        `INSERT INTO users (id, name, email, password_hash, role, created_at)
         SELECT ?, ?, ?, ?, 'Administrator', ?
         WHERE NOT EXISTS (SELECT 1 FROM users WHERE role = 'Administrator')
         ON CONFLICT(email) DO NOTHING`
      )
      .run(user.id, user.name, user.email.toLowerCase(), user.passwordHash, nowIso());
    return Number(result.changes) === 1;
  }

  async save(user: StoredUserRecord): Promise<void> {
    this.db
      .prepare(
        `INSERT INTO users (id, name, email, password_hash, role, created_at)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           name = excluded.name,
           email = excluded.email,
           password_hash = excluded.password_hash,
           role = excluded.role`
      )
      .run(user.id, user.name, user.email.toLowerCase(), user.passwordHash, user.role, nowIso());
  }
}

export class SqliteSessionRepository implements ISessionRepository {
  private static readonly REFRESH_TOMBSTONE_GRACE_MS = 7 * 24 * 60 * 60 * 1000;
  private readonly db: DatabaseSync;

  constructor(db: DatabaseSync) {
    this.db = db;
  }

  async save(session: StoredSessionRecord): Promise<void> {
    this.db
      .prepare(
        `INSERT INTO sessions (token_hash, user_id, family_id, created_at, expires_at)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(token_hash) DO UPDATE SET
           user_id = excluded.user_id,
           family_id = excluded.family_id,
           expires_at = excluded.expires_at`
      )
      .run(session.tokenHash, session.userId, session.familyId ?? null, session.createdAt, session.expiresAt);
  }

  async findByTokenHash(tokenHash: string): Promise<StoredSessionRecord | undefined> {
    const row = this.db
      .prepare('SELECT token_hash, user_id, family_id, created_at, expires_at FROM sessions WHERE token_hash = ? LIMIT 1')
      .get(tokenHash) as
      | { token_hash: string; user_id: string; family_id: string | null; created_at: number; expires_at: number }
      | undefined;

    if (!row) return undefined;
    return {
      tokenHash: row.token_hash,
      userId: row.user_id,
      ...(row.family_id ? { familyId: row.family_id } : {}),
      createdAt: row.created_at,
      expiresAt: row.expires_at,
    };
  }

  async deleteByTokenHash(tokenHash: string): Promise<void> {
    this.db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(tokenHash);
  }

  async deleteExpired(nowMs: number): Promise<void> {
    this.db.prepare('DELETE FROM sessions WHERE expires_at <= ?').run(nowMs);
    this.db.prepare('DELETE FROM refresh_tokens WHERE expires_at <= ?').run(
      nowMs - SqliteSessionRepository.REFRESH_TOMBSTONE_GRACE_MS
    );
  }

  async saveRefreshToken(tokenHash: string, userId: string, familyId: string, createdAt: number, expiresAt: number): Promise<void> {
    this.db.prepare('INSERT INTO refresh_tokens (token_hash, user_id, family_id, created_at, expires_at) VALUES (?, ?, ?, ?, ?)')
      .run(tokenHash, userId, familyId, createdAt, expiresAt);
  }

  async rotateRefreshToken(tokenHash: string, replacementHash: string, nowMs: number, expiresAt: number): Promise<{ userId: string; familyId: string } | null> {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const row = this.db.prepare('SELECT user_id, family_id, expires_at, used_at FROM refresh_tokens WHERE token_hash = ?').get(tokenHash) as
        { user_id: string; family_id: string; expires_at: number; used_at: number | null } | undefined;
      if (!row || row.expires_at <= nowMs) {
        this.db.exec('ROLLBACK');
        return null;
      }
      if (row.used_at !== null) {
        this.db.prepare('DELETE FROM refresh_tokens WHERE family_id = ?').run(row.family_id);
        this.db.prepare('DELETE FROM sessions WHERE family_id = ?').run(row.family_id);
        this.db.exec('COMMIT');
        return null;
      }
      this.db.prepare('UPDATE refresh_tokens SET used_at = ? WHERE token_hash = ? AND used_at IS NULL').run(nowMs, tokenHash);
      this.db.prepare('INSERT INTO refresh_tokens (token_hash, user_id, family_id, created_at, expires_at) VALUES (?, ?, ?, ?, ?)')
        .run(replacementHash, row.user_id, row.family_id, nowMs, expiresAt);
      this.db.exec('COMMIT');
      return { userId: row.user_id, familyId: row.family_id };
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  async revokeRefreshFamily(familyId: string): Promise<void> {
    this.db.prepare('DELETE FROM refresh_tokens WHERE family_id = ?').run(familyId);
    this.db.prepare('DELETE FROM sessions WHERE family_id = ?').run(familyId);
  }

  async revokeRefreshToken(tokenHash: string): Promise<string | null> {
    const row = this.db.prepare('SELECT family_id FROM refresh_tokens WHERE token_hash = ?').get(tokenHash) as { family_id: string } | undefined;
    if (row) {
      this.db.prepare('DELETE FROM refresh_tokens WHERE family_id = ?').run(row.family_id);
      this.db.prepare('DELETE FROM sessions WHERE family_id = ?').run(row.family_id);
    }
    return row?.family_id ?? null;
  }
}

export class SqliteWorkspaceRepository implements IWorkspaceRepository {
  private readonly db: DatabaseSync;

  constructor(db: DatabaseSync) {
    this.db = db;
  }

  private parseWorkspaceState(userId: string, rawJson: string): AppState {
    let parsed: unknown;
    try {
      parsed = JSON.parse(rawJson);
    } catch {
      throw new AppError(
        500,
        'Internal Server Error',
        `Stored workspace state for user ${userId} is corrupt; manual recovery required.`,
        'workspace-corrupt'
      );
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new AppError(
        500,
        'Internal Server Error',
        `Stored workspace state for user ${userId} has invalid structure; manual recovery required.`,
        'workspace-corrupt'
      );
    }
    const candidate = parsed as Partial<AppState>;
    if (!Array.isArray(candidate.devices) || !Array.isArray(candidate.rooms)) {
      throw new AppError(
        500,
        'Internal Server Error',
        `Stored workspace state for user ${userId} is missing required collections; manual recovery required.`,
        'workspace-corrupt'
      );
    }
    return candidate as AppState;
  }

  async get(userId: string): Promise<AppState | undefined> {
    const row = this.db
      .prepare('SELECT state_json FROM workspaces WHERE user_id = ? LIMIT 1')
      .get(userId) as { state_json: string } | undefined;

    if (!row) return undefined;
    return this.parseWorkspaceState(userId, row.state_json);
  }

  async set(userId: string, state: AppState): Promise<void> {
    this.db
      .prepare(
        `INSERT INTO workspaces (user_id, state_json, updated_at)
         VALUES (?, ?, ?)
         ON CONFLICT(user_id) DO UPDATE SET
           state_json = excluded.state_json,
           updated_at = excluded.updated_at`
      )
      .run(userId, JSON.stringify(state), nowIso());
  }

  async entries(): Promise<Array<{ userId: string; state: AppState }>> {
    const rows = this.db
      .prepare('SELECT user_id, state_json FROM workspaces')
      .all() as Array<{ user_id: string; state_json: string }>;

    const result: Array<{ userId: string; state: AppState }> = [];
    for (const row of rows) {
      try {
        result.push({
          userId: row.user_id,
          state: this.parseWorkspaceState(row.user_id, row.state_json),
        });
      } catch (error) {
        // Isolate corrupt workspace row so healthy workspaces continue operating.
        console.error(`Skipping corrupt workspace row for user ${row.user_id}:`, error instanceof Error ? error.message : 'corrupt');
      }
    }
    return result;
  }

  async ensureOwnerMembership(workspaceId: string, ownerUserId: string, name = 'Personal Workspace'): Promise<void> {
    this.db.prepare("UPDATE workspaces SET name = CASE WHEN name = '' THEN ? ELSE name END WHERE user_id = ?").run(name, workspaceId);
    this.db
      .prepare(
        `INSERT INTO workspace_members (workspace_id, user_id, role, joined_at)
         VALUES (?, ?, 'owner', ?)
         ON CONFLICT(workspace_id, user_id) DO NOTHING`
      )
      .run(workspaceId, ownerUserId, nowIso());
  }

  async listWorkspacesForUser(userId: string): Promise<import('@ruangkit/contracts').WorkspaceSummary[]> {
    const rows = this.db
      .prepare(
        `SELECT w.user_id AS id, w.name, wm.role, w.user_id AS owner_user_id
         FROM workspace_members wm
         JOIN workspaces w ON w.user_id = wm.workspace_id
         WHERE wm.user_id = ?
         ORDER BY (wm.role = 'owner') DESC, wm.joined_at ASC`
      )
      .all(userId) as Array<{ id: string; name: string; role: 'owner' | 'collaborator'; owner_user_id: string }>;
    return rows.map((r) => ({ id: r.id, name: r.name, role: r.role, ownerUserId: r.owner_user_id }));
  }

  async getMemberRole(workspaceId: string, userId: string): Promise<'owner' | 'collaborator' | null> {
    const row = this.db
      .prepare('SELECT role FROM workspace_members WHERE workspace_id = ? AND user_id = ? LIMIT 1')
      .get(workspaceId, userId) as { role: 'owner' | 'collaborator' } | undefined;
    return row?.role ?? null;
  }

  async listMembers(workspaceId: string): Promise<import('@ruangkit/contracts').WorkspaceMemberInfo[]> {
    const rows = this.db
      .prepare(
        `SELECT wm.user_id, u.name, u.email, wm.role, wm.joined_at
         FROM workspace_members wm
         JOIN users u ON u.id = wm.user_id
         WHERE wm.workspace_id = ?
         ORDER BY (wm.role = 'owner') DESC, wm.joined_at ASC`
      )
      .all(workspaceId) as Array<{ user_id: string; name: string; email: string; role: 'owner' | 'collaborator'; joined_at: string }>;
    return rows.map((r) => ({ userId: r.user_id, name: r.name, email: r.email, role: r.role, joinedAt: r.joined_at }));
  }

  async removeCollaborator(workspaceId: string, userId: string): Promise<boolean> {
    const res = this.db
      .prepare("DELETE FROM workspace_members WHERE workspace_id = ? AND user_id = ? AND role = 'collaborator'")
      .run(workspaceId, userId);
    return Number(res.changes) > 0;
  }

  async createInvitation(
    invite: Omit<import('../domain/ports.ts').StoredWorkspaceInvitation, 'createdAt' | 'acceptedAt' | 'acceptedByUserId' | 'revokedAt'>
  ): Promise<import('../domain/ports.ts').StoredWorkspaceInvitation> {
    const createdAt = nowIso();
    const email = invite.recipientEmail.trim().toLowerCase();
    this.db
      .prepare(
        `INSERT INTO workspace_invitations (id, workspace_id, invited_by_user_id, recipient_email, token_hash, created_at, expires_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`
      )
      .run(invite.id, invite.workspaceId, invite.invitedByUserId, email, invite.tokenHash, createdAt, invite.expiresAt);
    return {
      ...invite,
      recipientEmail: email,
      createdAt,
      acceptedAt: null,
      acceptedByUserId: null,
      revokedAt: null,
    };
  }

  async listInvitationsForWorkspace(workspaceId: string): Promise<import('../domain/ports.ts').StoredWorkspaceInvitation[]> {
    const rows = this.db
      .prepare(
        `SELECT id, workspace_id, invited_by_user_id, recipient_email, token_hash, created_at, expires_at, accepted_at, accepted_by_user_id, revoked_at
         FROM workspace_invitations WHERE workspace_id = ? ORDER BY created_at DESC`
      )
      .all(workspaceId) as Array<{
      id: string; workspace_id: string; invited_by_user_id: string; recipient_email: string;
      token_hash: string; created_at: string; expires_at: string;
      accepted_at: string | null; accepted_by_user_id: string | null; revoked_at: string | null;
    }>;
    return rows.map((r) => ({
      id: r.id, workspaceId: r.workspace_id, invitedByUserId: r.invited_by_user_id, recipientEmail: r.recipient_email,
      tokenHash: r.token_hash, createdAt: r.created_at, expiresAt: r.expires_at,
      acceptedAt: r.accepted_at, acceptedByUserId: r.accepted_by_user_id, revokedAt: r.revoked_at,
    }));
  }

  async listPendingInvitationsForEmail(email: string, now: string): Promise<import('../domain/ports.ts').StoredWorkspaceInvitation[]> {
    const rows = this.db
      .prepare(
        `SELECT wi.id, wi.workspace_id, w.name AS workspace_name, wi.invited_by_user_id, wi.recipient_email, wi.token_hash, wi.created_at, wi.expires_at
         FROM workspace_invitations wi
         JOIN workspaces w ON w.user_id = wi.workspace_id
         WHERE lower(wi.recipient_email) = ? AND wi.accepted_at IS NULL AND wi.revoked_at IS NULL AND wi.expires_at > ?
         ORDER BY wi.created_at DESC`
      )
      .all(email.trim().toLowerCase(), now) as Array<{
      id: string; workspace_id: string; workspace_name: string; invited_by_user_id: string;
      recipient_email: string; token_hash: string; created_at: string; expires_at: string;
    }>;
    return rows.map((r) => ({
      id: r.id, workspaceId: r.workspace_id, workspaceName: r.workspace_name, invitedByUserId: r.invited_by_user_id,
      recipientEmail: r.recipient_email, tokenHash: r.token_hash, createdAt: r.created_at, expiresAt: r.expires_at,
      acceptedAt: null, acceptedByUserId: null, revokedAt: null,
    }));
  }

  async acceptInvitationByTokenHash(
    tokenHash: string,
    actorUserId: string,
    actorEmail: string,
    now: string
  ): Promise<{ workspaceId: string } | null> {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const row = this.db
        .prepare(
          `SELECT id, workspace_id FROM workspace_invitations
           WHERE token_hash = ? AND lower(recipient_email) = ? AND accepted_at IS NULL AND revoked_at IS NULL AND expires_at > ?
           LIMIT 1`
        )
        .get(tokenHash, actorEmail.trim().toLowerCase(), now) as { id: string; workspace_id: string } | undefined;
      if (!row) {
        this.db.exec('ROLLBACK');
        return null;
      }
      this.db
        .prepare('UPDATE workspace_invitations SET accepted_at = ?, accepted_by_user_id = ? WHERE id = ?')
        .run(now, actorUserId, row.id);
      this.db
        .prepare(
          `INSERT INTO workspace_members (workspace_id, user_id, role, joined_at)
           VALUES (?, ?, 'collaborator', ?)
           ON CONFLICT(workspace_id, user_id) DO NOTHING`
        )
        .run(row.workspace_id, actorUserId, now);
      this.db.exec('COMMIT');
      return { workspaceId: row.workspace_id };
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
  }

  async revokeInvitation(workspaceId: string, invitationId: string, now: string): Promise<boolean> {
    const res = this.db
      .prepare('UPDATE workspace_invitations SET revoked_at = ? WHERE id = ? AND workspace_id = ? AND accepted_at IS NULL AND revoked_at IS NULL')
      .run(now, invitationId, workspaceId);
    return Number(res.changes) > 0;
  }
}

export class SqliteCloudMqttRepository implements ICloudMqttRepository {
  private readonly db: DatabaseSync;
  private readonly secrets: SecretStore;

  constructor(db: DatabaseSync) {
    this.db = db;
    this.secrets = new SecretStore();
    this.secrets.migrateColumn(db, 'cloud_mqtt_config', 'username');
    this.secrets.migrateColumn(db, 'cloud_mqtt_config', 'password');
  }

  async get(workspaceId?: string): Promise<StoredCloudMqttConfig | undefined> {
    const row = (workspaceId
      ? this.db
          .prepare(
            `SELECT owner_id, broker_url, username, password, client_group, use_shared_sub, updated_at
             FROM cloud_mqtt_config WHERE owner_id = ? LIMIT 1`
          )
          .get(workspaceId)
      : this.db
          .prepare(
            `SELECT owner_id, broker_url, username, password, client_group, use_shared_sub, updated_at
             FROM cloud_mqtt_config ORDER BY updated_at DESC LIMIT 1`
          )
          .get()) as
      | {
          broker_url: string;
          owner_id: string;
          username: string;
          password: string;
          client_group: string;
          use_shared_sub: number;
          updated_at: string;
        }
      | undefined;

    if (!row) return undefined;
    return {
      ownerId: row.owner_id || undefined,
      brokerUrl: row.broker_url,
      username: this.secrets.decrypt(row.username),
      password: this.secrets.decrypt(row.password),
      clientGroup: row.client_group,
      useSharedSub: row.use_shared_sub === 1,
      updatedAt: row.updated_at,
    };
  }

  async save(config: StoredCloudMqttConfig): Promise<void> {
    const rowId = config.ownerId || 'default';
    this.db
      .prepare(
        `INSERT INTO cloud_mqtt_config (id, owner_id, broker_url, username, password, client_group, use_shared_sub, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           owner_id = CASE WHEN excluded.owner_id != '' THEN excluded.owner_id ELSE cloud_mqtt_config.owner_id END,
           broker_url = excluded.broker_url,
           username = CASE WHEN excluded.broker_url != cloud_mqtt_config.broker_url THEN excluded.username
                           WHEN excluded.username != '' THEN excluded.username ELSE cloud_mqtt_config.username END,
           password = CASE WHEN excluded.broker_url != cloud_mqtt_config.broker_url THEN excluded.password
                           WHEN excluded.password != '' THEN excluded.password ELSE cloud_mqtt_config.password END,
           client_group = excluded.client_group,
           use_shared_sub = excluded.use_shared_sub,
           updated_at = excluded.updated_at`
      )
      .run(
        rowId,
        config.ownerId || '',
        config.brokerUrl.trim(),
        this.secrets.encrypt(config.username),
        this.secrets.encrypt(config.password),
        config.clientGroup,
        config.useSharedSub ? 1 : 0,
        config.updatedAt || nowIso()
      );
  }

  async listAll(): Promise<StoredCloudMqttConfig[]> {
    const rows = this.db
      .prepare(
        `SELECT owner_id, broker_url, username, password, client_group, use_shared_sub, updated_at
         FROM cloud_mqtt_config ORDER BY updated_at DESC`
      )
      .all() as Array<{
      broker_url: string;
      owner_id: string;
      username: string;
      password: string;
      client_group: string;
      use_shared_sub: number;
      updated_at: string;
    }>;
    return rows.map((row) => ({
      ownerId: row.owner_id || undefined,
      brokerUrl: row.broker_url,
      username: this.secrets.decrypt(row.username),
      password: this.secrets.decrypt(row.password),
      clientGroup: row.client_group,
      useSharedSub: row.use_shared_sub === 1,
      updatedAt: row.updated_at,
    }));
  }

  async clear(workspaceId?: string): Promise<void> {
    if (workspaceId) {
      this.db.prepare('DELETE FROM cloud_mqtt_config WHERE owner_id = ?').run(workspaceId);
    } else {
      this.db.prepare('DELETE FROM cloud_mqtt_config').run();
    }
  }
}

export class SqliteCoreRepository implements ICoreRepository {
  private readonly db: DatabaseSync;
  private logInsertCount = 0;
  private readonly secrets: SecretStore;

  constructor(db: DatabaseSync) {
    this.db = db;
    this.secrets = new SecretStore();
    this.secrets.migrateColumn(db, 'core_nodes', 'token');
  }

  async list(): Promise<StoredCoreRecord[]> {
    const rows = this.db
      .prepare(
        'SELECT id, owner_id, name, url, token, core_key, transport_mode, created_at, updated_at FROM core_nodes ORDER BY created_at ASC'
      )
      .all() as Array<{
      id: string;
      owner_id: string;
      name: string;
      url: string;
      token: string;
      core_key: string;
      transport_mode: string;
      created_at: string;
      updated_at: string;
    }>;

    return rows.map((r) => ({
      id: r.id,
      ownerId: r.owner_id || '',
      name: r.name,
      url: r.url,
      token: this.secrets.decrypt(r.token),
      coreKey: r.core_key || '',
      transportMode:
        r.transport_mode === 'cloud-mqtt' || r.transport_mode === 'hybrid'
          ? r.transport_mode
          : 'http',
      createdAt: r.created_at,
      updatedAt: r.updated_at,
    }));
  }

  async listByOwner(ownerId: string): Promise<StoredCoreRecord[]> {
    return (await this.list()).filter((record) => record.ownerId === ownerId);
  }

  async findById(id: string): Promise<StoredCoreRecord | undefined> {
    const row = this.db
      .prepare(
        'SELECT id, owner_id, name, url, token, core_key, transport_mode, created_at, updated_at FROM core_nodes WHERE id = ? LIMIT 1'
      )
      .get(id) as
      | {
          id: string;
          owner_id: string;
          name: string;
          url: string;
          token: string;
          core_key: string;
          transport_mode: string;
          created_at: string;
          updated_at: string;
        }
      | undefined;

    if (!row) return undefined;
    return {
      id: row.id,
      ownerId: row.owner_id || '',
      name: row.name,
      url: row.url,
      token: this.secrets.decrypt(row.token),
      coreKey: row.core_key || '',
      transportMode:
        row.transport_mode === 'cloud-mqtt' || row.transport_mode === 'hybrid'
          ? row.transport_mode
          : 'http',
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  async findByIdForOwner(id: string, ownerId: string): Promise<StoredCoreRecord | undefined> {
    const record = await this.findById(id);
    return record?.ownerId === ownerId ? record : undefined;
  }

  async upsert(core: StoredCoreRecord): Promise<void> {
    this.db
      .prepare(
        `INSERT INTO core_nodes (id, owner_id, name, url, token, core_key, transport_mode, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           owner_id = CASE WHEN excluded.owner_id != '' THEN excluded.owner_id ELSE core_nodes.owner_id END,
           name = excluded.name,
           url = excluded.url,
           token = excluded.token,
           core_key = excluded.core_key,
           transport_mode = excluded.transport_mode,
           updated_at = excluded.updated_at`
      )
      .run(
        core.id,
        core.ownerId || '',
        core.name,
        core.url,
        this.secrets.encrypt(core.token),
        core.coreKey || '',
        core.transportMode || 'http',
        core.createdAt,
        core.updatedAt
      );
  }

  async delete(id: string): Promise<boolean> {
    const res = this.db.prepare('DELETE FROM core_nodes WHERE id = ?').run(id);
    return Number(res.changes) > 0;
  }

  async appendLog(coreId: string, entry: CoreLogEntry): Promise<void> {
    const logId = entry.id || `cl-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    const ownerId = (await this.findById(coreId))?.ownerId || '';
    this.db
      .prepare(
        `INSERT OR IGNORE INTO core_logs (id, owner_id, core_id, timestamp, level, module, device_id, message, traceparent)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        logId,
        ownerId,
        coreId,
        entry.timestamp,
        entry.level,
        entry.module,
        entry.deviceId ?? null,
        entry.message,
        entry.traceparent ?? null
      );

    this.logInsertCount += 1;
    if (this.logInsertCount % 25 !== 0) return;
    const total = this.db.prepare('SELECT COUNT(*) AS total FROM core_logs').get() as { total: number };
    if (total.total > 350) {
      this.db.prepare(
        `DELETE FROM core_logs WHERE id IN (
           SELECT id FROM core_logs ORDER BY timestamp ASC LIMIT ?
         )`
      ).run(total.total - 300);
    }
  }

  async listLogs(coreId?: string, limit = 160): Promise<CoreLogEntry[]> {
    const safeLimit = Math.min(300, Math.max(1, limit));
    const rows = (
      coreId
        ? this.db
            .prepare(
              `SELECT id, core_id, timestamp, level, module, device_id, message, traceparent
               FROM core_logs WHERE core_id = ? ORDER BY timestamp DESC LIMIT ?`
            )
            .all(coreId, safeLimit)
        : this.db
            .prepare(
              `SELECT id, core_id, timestamp, level, module, device_id, message, traceparent
               FROM core_logs ORDER BY timestamp DESC LIMIT ?`
            )
            .all(safeLimit)
    ) as Array<{
      id: string;
      core_id: string;
      timestamp: string;
      level: CoreLogLevel;
      module: CoreLogModule;
      device_id: string | null;
      message: string;
      traceparent: string | null;
    }>;

    return rows.map((r) => ({
      id: r.id,
      coreId: r.core_id,
      timestamp: r.timestamp,
      level: r.level,
      module: r.module,
      ...(r.device_id ? { deviceId: r.device_id } : {}),
      message: r.message,
      ...(r.traceparent ? { traceparent: r.traceparent } : {}),
    }));
  }

  async clearLogs(coreId?: string): Promise<void> {
    if (coreId) {
      this.db.prepare('DELETE FROM core_logs WHERE core_id = ?').run(coreId);
      return;
    }
    this.db.prepare('DELETE FROM core_logs').run();
  }
}
