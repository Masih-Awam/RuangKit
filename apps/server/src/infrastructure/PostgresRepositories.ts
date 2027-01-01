import type { AppState, CoreLogEntry, CoreTransportMode } from '@ruangkit/contracts';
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
import type { PostgresDatabase } from './PostgresDatabase.ts';
import type { SecretStore } from './SecretStore.ts';

export class PostgresUserRepository implements IUserRepository {
  constructor(private readonly db: PostgresDatabase) {}

  async findByEmail(email: string): Promise<StoredUserRecord | undefined> {
    const clean = email.trim().toLowerCase();
    const res = await this.db.query<{
      id: string;
      name: string;
      email: string;
      password_hash: string;
      role: StoredUserRecord['role'];
    }>('SELECT id, name, email, password_hash, role FROM users WHERE email = $1', [clean]);
    const row = res.rows[0];
    return row
      ? { id: row.id, name: row.name, email: row.email, passwordHash: row.password_hash, role: row.role }
      : undefined;
  }

  async findById(id: string): Promise<StoredUserRecord | undefined> {
    const res = await this.db.query<{
      id: string;
      name: string;
      email: string;
      password_hash: string | null;
      role: StoredUserRecord['role'];
    }>('SELECT id, name, email, password_hash, role FROM users WHERE id = $1', [id]);
    const row = res.rows[0];
    return row
      ? { id: row.id, name: row.name, email: row.email, passwordHash: row.password_hash ?? '', role: row.role }
      : undefined;
  }

  async findByIdentity(providerIss: string, providerSub: string): Promise<StoredUserRecord | undefined> {
    const res = await this.db.query<{
      id: string;
      name: string;
      email: string;
      password_hash: string | null;
      role: StoredUserRecord['role'];
    }>(
      `SELECT u.id, u.name, u.email, u.password_hash, u.role
       FROM user_identities ui
       JOIN users u ON u.id = ui.user_id
       WHERE ui.provider_iss = $1 AND ui.provider_sub = $2`,
      [providerIss, providerSub]
    );
    const row = res.rows[0];
    return row
      ? { id: row.id, name: row.name, email: row.email, passwordHash: row.password_hash ?? '', role: row.role }
      : undefined;
  }

  async linkIdentity(providerIss: string, providerSub: string, userId: string): Promise<void> {
    await this.db.query(
      `INSERT INTO user_identities (provider_iss, provider_sub, user_id)
       VALUES ($1, $2, $3)
       ON CONFLICT (provider_iss, provider_sub) DO NOTHING`,
      [providerIss, providerSub, userId]
    );
  }

  async hasAdministrator(): Promise<boolean> {
    const res = await this.db.query<{ exists: boolean }>(
      "SELECT EXISTS(SELECT 1 FROM users WHERE role = 'Administrator') AS exists"
    );
    return Boolean(res.rows[0]?.exists);
  }

  async createAdministratorIfNone(user: StoredUserRecord): Promise<boolean> {
    const cleanEmail = user.email.trim().toLowerCase();
    return this.db.withTransaction(async (client) => {
      await client.query('SELECT pg_advisory_xact_lock(918273645)');
      const adminCheck = await client.query<{ exists: boolean }>(
        "SELECT EXISTS(SELECT 1 FROM users WHERE role = 'Administrator') AS exists"
      );
      if (adminCheck.rows[0]?.exists) return false;
      const emailCheck = await client.query<{ exists: boolean }>(
        'SELECT EXISTS(SELECT 1 FROM users WHERE email = $1) AS exists',
        [cleanEmail]
      );
      if (emailCheck.rows[0]?.exists) return false;
      await client.query(
        'INSERT INTO users (id, name, email, password_hash, role) VALUES ($1, $2, $3, $4, $5)',
        [user.id, user.name, cleanEmail, user.passwordHash, 'Administrator']
      );
      return true;
    });
  }

  async save(user: StoredUserRecord): Promise<void> {
    await this.db.query(
      `INSERT INTO users (id, name, email, password_hash, role)
       VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (id) DO UPDATE SET
         name = EXCLUDED.name,
         email = EXCLUDED.email,
         password_hash = EXCLUDED.password_hash,
         role = EXCLUDED.role`,
      [user.id, user.name, user.email.trim().toLowerCase(), user.passwordHash, user.role]
    );
  }
}

export class SessionFamilyRevokedError extends Error {
  constructor() {
    super('Session refresh family has been revoked.');
    this.name = 'SessionFamilyRevokedError';
  }
}

export class PostgresSessionRepository implements ISessionRepository {
  private static readonly REFRESH_TOMBSTONE_GRACE_MS = 7 * 24 * 60 * 60 * 1000;

  constructor(private readonly db: PostgresDatabase) {}

  async save(session: StoredSessionRecord): Promise<void> {
    if (session.familyId) {
      const inserted = await this.db.withTransaction(async (client) => {
        await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [session.familyId]);
        const res = await client.query(
          `INSERT INTO sessions (token_hash, user_id, family_id, created_at, expires_at)
           SELECT $1, $2, $3, $4, $5
           WHERE EXISTS (
             SELECT 1 FROM refresh_tokens WHERE family_id = $3 AND revoked_at IS NULL
           )
           AND NOT EXISTS (
             SELECT 1 FROM refresh_tokens WHERE family_id = $3 AND revoked_at IS NOT NULL
           )
           ON CONFLICT (token_hash) DO UPDATE SET
             user_id = EXCLUDED.user_id,
             family_id = EXCLUDED.family_id,
             created_at = EXCLUDED.created_at,
             expires_at = EXCLUDED.expires_at`,
          [session.tokenHash, session.userId, session.familyId, session.createdAt, session.expiresAt]
        );
        return (res.rowCount ?? 0) > 0;
      });
      if (!inserted) {
        throw new SessionFamilyRevokedError();
      }
      return;
    }
    await this.db.query(
      `INSERT INTO sessions (token_hash, user_id, family_id, created_at, expires_at)
       VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (token_hash) DO UPDATE SET
         user_id = EXCLUDED.user_id,
         family_id = EXCLUDED.family_id,
         created_at = EXCLUDED.created_at,
         expires_at = EXCLUDED.expires_at`,
      [session.tokenHash, session.userId, null, session.createdAt, session.expiresAt]
    );
  }

  async findByTokenHash(tokenHash: string): Promise<StoredSessionRecord | undefined> {
    const res = await this.db.query<{
      token_hash: string;
      user_id: string;
      family_id: string | null;
      created_at: string;
      expires_at: string;
    }>('SELECT token_hash, user_id, family_id, created_at, expires_at FROM sessions WHERE token_hash = $1', [tokenHash]);
    const row = res.rows[0];
    if (!row) return undefined;
    return {
      tokenHash: row.token_hash,
      userId: row.user_id,
      ...(row.family_id ? { familyId: row.family_id } : {}),
      createdAt: Number(row.created_at),
      expiresAt: Number(row.expires_at),
    };
  }

  async deleteByTokenHash(tokenHash: string): Promise<void> {
    await this.db.query('DELETE FROM sessions WHERE token_hash = $1', [tokenHash]);
  }

  async deleteExpired(nowMs: number): Promise<void> {
    await this.db.query('DELETE FROM sessions WHERE expires_at <= $1', [nowMs]);
    // Keep expired/revoked refresh token tombstones for a bounded grace window so replay is still detected.
    const tombstoneCutoff = nowMs - PostgresSessionRepository.REFRESH_TOMBSTONE_GRACE_MS;
    await this.db.query('DELETE FROM refresh_tokens WHERE expires_at <= $1', [tombstoneCutoff]);
  }

  async saveRefreshToken(
    tokenHash: string,
    userId: string,
    familyId: string,
    createdAt: number,
    expiresAt: number
  ): Promise<void> {
    await this.db.query(
      `INSERT INTO refresh_tokens (token_hash, user_id, family_id, created_at, expires_at)
       VALUES ($1, $2, $3, $4, $5)`,
      [tokenHash, userId, familyId, createdAt, expiresAt]
    );
  }

  async rotateRefreshToken(
    tokenHash: string,
    replacementHash: string,
    nowMs: number,
    expiresAt: number
  ): Promise<{ userId: string; familyId: string } | null> {
    return this.db.withTransaction(async (client) => {
      const lookup = await client.query<{ family_id: string }>(
        'SELECT family_id FROM refresh_tokens WHERE token_hash = $1',
        [tokenHash]
      );
      const familyId = lookup.rows[0]?.family_id;
      if (!familyId) return null;

      // Serialize all mutations for this family on one stable advisory lock to prevent deadlocks.
      await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [familyId]);

      const res = await client.query<{
        user_id: string;
        family_id: string;
        expires_at: string;
        rotated_at: string | null;
        revoked_at: string | null;
      }>(
        `SELECT user_id, family_id, expires_at, rotated_at, revoked_at
         FROM refresh_tokens
         WHERE token_hash = $1
         FOR UPDATE`,
        [tokenHash]
      );
      const row = res.rows[0];
      if (!row) return null;

      if (row.rotated_at !== null || row.revoked_at !== null) {
        // Replay detected: revoke entire family and all its access sessions atomically.
        await client.query(
          'UPDATE refresh_tokens SET revoked_at = COALESCE(revoked_at, $1) WHERE family_id = $2',
          [nowMs, row.family_id]
        );
        await client.query('DELETE FROM sessions WHERE family_id = $1', [row.family_id]);
        return null;
      }

      if (Number(row.expires_at) <= nowMs) {
        await client.query('UPDATE refresh_tokens SET revoked_at = $1 WHERE token_hash = $2', [
          nowMs,
          tokenHash,
        ]);
        return null;
      }

      await client.query(
        'UPDATE refresh_tokens SET rotated_at = $1, replaced_by = $2 WHERE token_hash = $3',
        [nowMs, replacementHash, tokenHash]
      );
      await client.query(
        `INSERT INTO refresh_tokens (token_hash, user_id, family_id, created_at, expires_at)
         VALUES ($1, $2, $3, $4, $5)`,
        [replacementHash, row.user_id, row.family_id, nowMs, expiresAt]
      );
      return { userId: row.user_id, familyId: row.family_id };
    });
  }

  async revokeRefreshFamily(familyId: string): Promise<void> {
    await this.db.withTransaction(async (client) => {
      await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [familyId]);
      await client.query(
        'UPDATE refresh_tokens SET revoked_at = COALESCE(revoked_at, $1) WHERE family_id = $2',
        [Date.now(), familyId]
      );
      await client.query('DELETE FROM sessions WHERE family_id = $1', [familyId]);
    });
  }

  async revokeRefreshToken(tokenHash: string): Promise<string | null> {
    return this.db.withTransaction(async (client) => {
      const lookup = await client.query<{ family_id: string }>(
        'SELECT family_id FROM refresh_tokens WHERE token_hash = $1',
        [tokenHash]
      );
      const familyId = lookup.rows[0]?.family_id ?? null;
      if (!familyId) return null;
      await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [familyId]);
      const now = Date.now();
      await client.query(
        'UPDATE refresh_tokens SET revoked_at = COALESCE(revoked_at, $1) WHERE family_id = $2',
        [now, familyId]
      );
      await client.query('DELETE FROM sessions WHERE family_id = $1', [familyId]);
      return familyId;
    });
  }

  async isRefreshFamilyRevoked(familyId: string): Promise<boolean> {
    const res = await this.db.query<{ revoked: boolean }>(
      'SELECT EXISTS(SELECT 1 FROM refresh_tokens WHERE family_id = $1 AND revoked_at IS NOT NULL) AS revoked',
      [familyId]
    );
    return Boolean(res.rows[0]?.revoked);
  }
}

export class PostgresCloudMqttRepository implements ICloudMqttRepository {
  constructor(
    private readonly db: PostgresDatabase,
    private readonly secrets: SecretStore
  ) {}

  async get(workspaceId?: string): Promise<StoredCloudMqttConfig | undefined> {
    const res = workspaceId
      ? await this.db.query<{
          owner_id: string | null;
          broker_url: string;
          username: string;
          password: string;
          client_group: string;
          use_shared_sub: boolean;
          updated_at: Date;
        }>(
          'SELECT owner_id, broker_url, username, password, client_group, use_shared_sub, updated_at FROM cloud_mqtt_config WHERE workspace_id = $1',
          [workspaceId]
        )
      : await this.db.query<{
          owner_id: string | null;
          broker_url: string;
          username: string;
          password: string;
          client_group: string;
          use_shared_sub: boolean;
          updated_at: Date;
        }>(
          'SELECT owner_id, broker_url, username, password, client_group, use_shared_sub, updated_at FROM cloud_mqtt_config ORDER BY updated_at DESC LIMIT 1'
        );
    const row = res.rows[0];
    if (!row) return undefined;
    return {
      ownerId: row.owner_id ?? undefined,
      brokerUrl: row.broker_url,
      username: row.username ? this.secrets.decrypt(row.username) : '',
      password: row.password ? this.secrets.decrypt(row.password) : '',
      clientGroup: row.client_group,
      useSharedSub: Boolean(row.use_shared_sub),
      updatedAt: row.updated_at.toISOString(),
    };
  }

  async save(config: StoredCloudMqttConfig): Promise<void> {
    if (!config.ownerId) {
      throw new Error('workspaceId/ownerId is required to save cloud_mqtt_config');
    }
    const encUser = config.username ? this.secrets.encrypt(config.username) : '';
    const encPass = config.password ? this.secrets.encrypt(config.password) : '';
    await this.db.query(
      `INSERT INTO cloud_mqtt_config (workspace_id, owner_id, broker_url, username, password, client_group, use_shared_sub, updated_at)
       VALUES ($1, $1, $2, $3, $4, $5, $6, $7)
       ON CONFLICT (workspace_id) DO UPDATE SET
         owner_id = EXCLUDED.owner_id,
         broker_url = EXCLUDED.broker_url,
         username = EXCLUDED.username,
         password = EXCLUDED.password,
         client_group = EXCLUDED.client_group,
         use_shared_sub = EXCLUDED.use_shared_sub,
         updated_at = EXCLUDED.updated_at`,
      [
        config.ownerId,
        config.brokerUrl,
        encUser,
        encPass,
        config.clientGroup,
        config.useSharedSub,
        config.updatedAt || new Date().toISOString(),
      ]
    );
  }

  async listAll(): Promise<StoredCloudMqttConfig[]> {
    const res = await this.db.query<{
      owner_id: string | null;
      broker_url: string;
      username: string;
      password: string;
      client_group: string;
      use_shared_sub: boolean;
      updated_at: Date;
    }>(
      'SELECT COALESCE(workspace_id, owner_id) AS owner_id, broker_url, username, password, client_group, use_shared_sub, updated_at FROM cloud_mqtt_config ORDER BY updated_at DESC'
    );
    return res.rows.map((row) => ({
      ownerId: row.owner_id ?? undefined,
      brokerUrl: row.broker_url,
      username: row.username ? this.secrets.decrypt(row.username) : '',
      password: row.password ? this.secrets.decrypt(row.password) : '',
      clientGroup: row.client_group,
      useSharedSub: Boolean(row.use_shared_sub),
      updatedAt: row.updated_at.toISOString(),
    }));
  }

  async clear(workspaceId?: string): Promise<void> {
    if (workspaceId) {
      await this.db.query('DELETE FROM cloud_mqtt_config WHERE workspace_id = $1', [workspaceId]);
    } else {
      await this.db.query('DELETE FROM cloud_mqtt_config');
    }
  }
}

function normalizeCoreTransportMode(raw: string): CoreTransportMode {
  if (raw === 'http' || raw === 'cloud-mqtt' || raw === 'hybrid') return raw;
  if (raw === 'local') return 'http';
  if (raw === 'cloud') return 'cloud-mqtt';
  throw new Error(`Invalid stored core transport_mode: ${raw}`);
}

export class PostgresCoreRepository implements ICoreRepository {
  constructor(
    private readonly db: PostgresDatabase,
    private readonly secrets: SecretStore
  ) {}

  private mapRow(row: {
    id: string;
    owner_id: string | null;
    name: string;
    url: string;
    token: string;
    core_key: string;
    transport_mode: string;
    created_at: Date;
    updated_at: Date;
  }): StoredCoreRecord {
    return {
      id: row.id,
      ownerId: row.owner_id ?? undefined,
      name: row.name,
      url: row.url,
      token: row.token ? this.secrets.decrypt(row.token) : '',
      coreKey: row.core_key,
      transportMode: normalizeCoreTransportMode(row.transport_mode),
      createdAt: row.created_at.toISOString(),
      updatedAt: row.updated_at.toISOString(),
    };
  }

  async list(): Promise<StoredCoreRecord[]> {
    const res = await this.db.query<{
      id: string;
      owner_id: string | null;
      name: string;
      url: string;
      token: string;
      core_key: string;
      transport_mode: string;
      created_at: Date;
      updated_at: Date;
    }>('SELECT id, owner_id, name, url, token, core_key, transport_mode, created_at, updated_at FROM core_nodes ORDER BY created_at ASC');
    return res.rows.map((r) => this.mapRow(r));
  }

  async listByOwner(ownerId: string): Promise<StoredCoreRecord[]> {
    const res = await this.db.query<{
      id: string;
      owner_id: string | null;
      name: string;
      url: string;
      token: string;
      core_key: string;
      transport_mode: string;
      created_at: Date;
      updated_at: Date;
    }>(
      'SELECT id, owner_id, name, url, token, core_key, transport_mode, created_at, updated_at FROM core_nodes WHERE owner_id = $1 ORDER BY created_at ASC',
      [ownerId]
    );
    return res.rows.map((r) => this.mapRow(r));
  }

  async findById(id: string): Promise<StoredCoreRecord | undefined> {
    const res = await this.db.query<{
      id: string;
      owner_id: string | null;
      name: string;
      url: string;
      token: string;
      core_key: string;
      transport_mode: string;
      created_at: Date;
      updated_at: Date;
    }>(
      'SELECT id, owner_id, name, url, token, core_key, transport_mode, created_at, updated_at FROM core_nodes WHERE id = $1',
      [id]
    );
    return res.rows[0] ? this.mapRow(res.rows[0]) : undefined;
  }

  async findByIdForOwner(id: string, ownerId: string): Promise<StoredCoreRecord | undefined> {
    const res = await this.db.query<{
      id: string;
      owner_id: string | null;
      name: string;
      url: string;
      token: string;
      core_key: string;
      transport_mode: string;
      created_at: Date;
      updated_at: Date;
    }>(
      'SELECT id, owner_id, name, url, token, core_key, transport_mode, created_at, updated_at FROM core_nodes WHERE id = $1 AND owner_id = $2',
      [id, ownerId]
    );
    return res.rows[0] ? this.mapRow(res.rows[0]) : undefined;
  }

  async upsert(core: StoredCoreRecord): Promise<void> {
    const encToken = core.token ? this.secrets.encrypt(core.token) : '';
    await this.db.query(
      `INSERT INTO core_nodes (id, owner_id, name, url, token, core_key, transport_mode, created_at, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
       ON CONFLICT (id) DO UPDATE SET
         owner_id = EXCLUDED.owner_id,
         name = EXCLUDED.name,
         url = EXCLUDED.url,
         token = EXCLUDED.token,
         core_key = EXCLUDED.core_key,
         transport_mode = EXCLUDED.transport_mode,
         updated_at = EXCLUDED.updated_at`,
      [
        core.id,
        core.ownerId ?? null,
        core.name,
        core.url,
        encToken,
        core.coreKey,
        core.transportMode,
        core.createdAt || new Date().toISOString(),
        core.updatedAt || new Date().toISOString(),
      ]
    );
  }

  async delete(id: string): Promise<boolean> {
    const res = await this.db.query('DELETE FROM core_nodes WHERE id = $1', [id]);
    return (res.rowCount ?? 0) > 0;
  }

  async appendLog(coreId: string, entry: CoreLogEntry): Promise<void> {
    await this.db.query(
      'INSERT INTO core_logs (core_id, level, module, device_id, traceparent, message, timestamp) VALUES ($1, $2, $3, $4, $5, $6, $7)',
      [
        coreId,
        entry.level,
        entry.module || 'system',
        entry.deviceId ?? null,
        entry.traceparent ?? null,
        entry.message,
        entry.timestamp || new Date().toISOString(),
      ]
    );
    // Keep bounded per-core logs (max 200)
    await this.db.query(
      `DELETE FROM core_logs
       WHERE core_id = $1
         AND id NOT IN (
           SELECT id FROM core_logs WHERE core_id = $1 ORDER BY timestamp DESC, id DESC LIMIT 200
         )`,
      [coreId]
    );
  }

  async listLogs(coreId?: string, limit = 160): Promise<CoreLogEntry[]> {
    const safeLimit = Math.max(1, Math.min(500, limit));
    const res = coreId
      ? await this.db.query<{
          id: string;
          core_id: string;
          level: CoreLogEntry['level'];
          module: CoreLogEntry['module'];
          device_id: string | null;
          traceparent: string | null;
          message: string;
          timestamp: Date;
        }>(
          'SELECT id::text AS id, core_id, level, module, device_id, traceparent, message, timestamp FROM core_logs WHERE core_id = $1 ORDER BY timestamp DESC, id DESC LIMIT $2',
          [coreId, safeLimit]
        )
      : await this.db.query<{
          id: string;
          core_id: string;
          level: CoreLogEntry['level'];
          module: CoreLogEntry['module'];
          device_id: string | null;
          traceparent: string | null;
          message: string;
          timestamp: Date;
        }>(
          'SELECT id::text AS id, core_id, level, module, device_id, traceparent, message, timestamp FROM core_logs ORDER BY timestamp DESC, id DESC LIMIT $1',
          [safeLimit]
        );
    return res.rows.map((r) => ({
      id: r.id,
      coreId: r.core_id,
      level: r.level,
      module: r.module || ('system' as CoreLogEntry['module']),
      ...(r.device_id ? { deviceId: r.device_id } : {}),
      ...(r.traceparent ? { traceparent: r.traceparent } : {}),
      message: r.message,
      timestamp: r.timestamp.toISOString(),
    }));
  }

  async clearLogs(coreId?: string): Promise<void> {
    if (coreId) {
      await this.db.query('DELETE FROM core_logs WHERE core_id = $1', [coreId]);
    } else {
      await this.db.query('DELETE FROM core_logs');
    }
  }
}

export { PostgresWorkspaceRepository } from './PostgresWorkspaceRepository.ts';
