import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const SQLITE_FILE_SUFFIXES = ['', '-wal', '-shm'] as const;

function assertRegularSqliteFile(filePath: string): void {
  const stat = fs.lstatSync(filePath);
  if (stat.isSymbolicLink() || !stat.isFile()) {
    throw new Error(`SQLite database path must be a regular file: ${filePath}`);
  }
}

function secureSqliteFile(filePath: string): void {
  if (process.platform !== 'win32') {
    fs.chmodSync(filePath, 0o600);
  }
}

function prepareSqliteStorage(dbPath: string): void {
  if (dbPath === ':memory:') return;
  const parent = path.dirname(dbPath);
  const parentExisted = fs.existsSync(parent);
  fs.mkdirSync(parent, { recursive: true, mode: 0o700 });
  if (!parentExisted && process.platform !== 'win32') {
    fs.chmodSync(parent, 0o700);
  }

  try {
    assertRegularSqliteFile(dbPath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    const descriptor = fs.openSync(dbPath, 'a', 0o600);
    fs.closeSync(descriptor);
  }
  secureSqliteFile(dbPath);

  // Existing sidecars must also be regular private files. Missing sidecars
  // are created by SQLite under a restrictive temporary umask while opening.
  for (const suffix of ['-wal', '-shm'] as const) {
    const filePath = `${dbPath}${suffix}`;
    try {
      assertRegularSqliteFile(filePath);
      secureSqliteFile(filePath);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
  }
}

function secureSqliteStorage(dbPath: string): void {
  if (dbPath === ':memory:') return;
  for (const suffix of SQLITE_FILE_SUFFIXES) {
    const filePath = `${dbPath}${suffix}`;
    try {
      assertRegularSqliteFile(filePath);
      secureSqliteFile(filePath);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
  }
}

export const BACKEND_SCHEMA_VERSION = 4;

function hasColumn(db: DatabaseSync, table: string, column: string): boolean {
  const rows = db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>;
  return rows.some((row) => row.name === column);
}

export function openSqliteDatabase(dbPath: string): DatabaseSync {
  prepareSqliteStorage(dbPath);

  const previousUmask = dbPath !== ':memory:' && process.platform !== 'win32' ? process.umask(0o077) : undefined;
  let db: DatabaseSync;
  try {
    db = new DatabaseSync(dbPath);
    if (dbPath !== ':memory:') {
      db.exec('PRAGMA journal_mode = WAL;');
    }
  } finally {
    if (previousUmask !== undefined) process.umask(previousUmask);
  }
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec('PRAGMA busy_timeout = 5000;');
  secureSqliteStorage(dbPath);

  try {
    const versionRow = db.prepare('PRAGMA user_version').get() as { user_version?: number } | undefined;
    const currentVersion = Number(versionRow?.user_version ?? 0);
    if (currentVersion > BACKEND_SCHEMA_VERSION) {
      throw new Error(
        `Unsupported newer backend database schema version ${currentVersion} (supported <= ${BACKEND_SCHEMA_VERSION}).`
      );
    }

    db.exec('BEGIN IMMEDIATE;');
    try {
    db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      email TEXT NOT NULL UNIQUE,
      password_hash TEXT NOT NULL DEFAULT '',
      role TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS user_identities (
      provider_iss TEXT NOT NULL,
      provider_sub TEXT NOT NULL,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      created_at TEXT NOT NULL,
      PRIMARY KEY (provider_iss, provider_sub)
    );
    CREATE INDEX IF NOT EXISTS idx_user_identities_user ON user_identities(user_id);

    CREATE TABLE IF NOT EXISTS sessions (
      token_hash TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      family_id TEXT,
      created_at INTEGER NOT NULL,
      expires_at INTEGER NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);

    CREATE TABLE IF NOT EXISTS refresh_tokens (
      token_hash TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      family_id TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      expires_at INTEGER NOT NULL,
      used_at INTEGER
    );
    CREATE INDEX IF NOT EXISTS idx_refresh_family ON refresh_tokens(family_id);
    CREATE INDEX IF NOT EXISTS idx_refresh_expiry ON refresh_tokens(expires_at);

    CREATE TABLE IF NOT EXISTS workspaces (
      user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
      name TEXT NOT NULL DEFAULT 'Personal Workspace',
      state_json TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS workspace_members (
      workspace_id TEXT NOT NULL REFERENCES workspaces(user_id) ON DELETE CASCADE,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      role TEXT NOT NULL CHECK (role IN ('owner', 'collaborator')),
      joined_at TEXT NOT NULL,
      PRIMARY KEY (workspace_id, user_id)
    );
    CREATE INDEX IF NOT EXISTS idx_workspace_members_user ON workspace_members(user_id);

    CREATE TABLE IF NOT EXISTS workspace_invitations (
      id TEXT PRIMARY KEY,
      workspace_id TEXT NOT NULL REFERENCES workspaces(user_id) ON DELETE CASCADE,
      invited_by_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      recipient_email TEXT NOT NULL,
      token_hash TEXT NOT NULL UNIQUE,
      created_at TEXT NOT NULL,
      expires_at TEXT NOT NULL,
      accepted_at TEXT,
      accepted_by_user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
      revoked_at TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_workspace_invitations_ws ON workspace_invitations(workspace_id);
    CREATE INDEX IF NOT EXISTS idx_workspace_invitations_email ON workspace_invitations(lower(recipient_email));

    CREATE TABLE IF NOT EXISTS cloud_mqtt_config (
      id TEXT PRIMARY KEY,
      owner_id TEXT NOT NULL DEFAULT '',
      broker_url TEXT NOT NULL,
      username TEXT NOT NULL DEFAULT '',
      password TEXT NOT NULL DEFAULT '',
      client_group TEXT NOT NULL DEFAULT 'ruangkit-cloud',
      use_shared_sub INTEGER NOT NULL DEFAULT 1,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS core_nodes (
      id TEXT PRIMARY KEY,
      owner_id TEXT NOT NULL DEFAULT '',
      name TEXT NOT NULL,
      url TEXT NOT NULL DEFAULT '',
      token TEXT NOT NULL DEFAULT '',
      core_key TEXT NOT NULL DEFAULT '',
      transport_mode TEXT NOT NULL DEFAULT 'http',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS core_logs (
      id TEXT PRIMARY KEY,
      owner_id TEXT NOT NULL DEFAULT '',
      core_id TEXT NOT NULL REFERENCES core_nodes(id) ON DELETE CASCADE,
      timestamp TEXT NOT NULL,
      level TEXT NOT NULL,
      module TEXT NOT NULL,
      device_id TEXT,
      message TEXT NOT NULL,
      traceparent TEXT
    );

    CREATE INDEX IF NOT EXISTS idx_core_logs_core_ts ON core_logs(core_id, timestamp DESC);
    CREATE INDEX IF NOT EXISTS idx_core_logs_ts_id ON core_logs(timestamp ASC, id ASC);

    CREATE TABLE IF NOT EXISTS trace_errors (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      trace_id TEXT NOT NULL,
      traceparent TEXT NOT NULL,
      timestamp TEXT NOT NULL,
      status INTEGER NOT NULL,
      source TEXT NOT NULL,
      location TEXT NOT NULL,
      original_message TEXT NOT NULL,
      stack TEXT
    );

    CREATE INDEX IF NOT EXISTS idx_trace_errors_trace_id ON trace_errors(trace_id);

    CREATE TABLE IF NOT EXISTS jwks_keys (
      kid TEXT PRIMARY KEY,
      private_jwk_json TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
  `);

  // Safe additive column checks for existing SQLite files; unexpected SQL errors fail closed.
  const safeMigrations: Array<{ table: string; column: string; sql: string }> = [
    { table: 'sessions', column: 'family_id', sql: `ALTER TABLE sessions ADD COLUMN family_id TEXT` },
    { table: 'core_nodes', column: 'owner_id', sql: `ALTER TABLE core_nodes ADD COLUMN owner_id TEXT NOT NULL DEFAULT ''` },
    { table: 'cloud_mqtt_config', column: 'owner_id', sql: `ALTER TABLE cloud_mqtt_config ADD COLUMN owner_id TEXT NOT NULL DEFAULT ''` },
    { table: 'core_logs', column: 'owner_id', sql: `ALTER TABLE core_logs ADD COLUMN owner_id TEXT NOT NULL DEFAULT ''` },
    { table: 'core_nodes', column: 'core_key', sql: `ALTER TABLE core_nodes ADD COLUMN core_key TEXT NOT NULL DEFAULT ''` },
    { table: 'core_nodes', column: 'transport_mode', sql: `ALTER TABLE core_nodes ADD COLUMN transport_mode TEXT NOT NULL DEFAULT 'http'` },
  ];
    for (const migration of safeMigrations) {
      if (!hasColumn(db, migration.table, migration.column)) {
        db.exec(migration.sql);
      }
    }

    if (currentVersion < 2) {
      db.exec(`
      CREATE TABLE IF NOT EXISTS activity_history (
        id TEXT NOT NULL,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        timestamp TEXT NOT NULL,
        device_or_place TEXT NOT NULL,
        room_name TEXT NOT NULL,
        source TEXT NOT NULL,
        source_detail TEXT NOT NULL,
        status_label TEXT NOT NULL,
        badge_tone TEXT NOT NULL,
        traceparent TEXT,
        PRIMARY KEY (user_id, id)
      );
      CREATE INDEX IF NOT EXISTS idx_activity_history_user_ts ON activity_history(user_id, timestamp DESC, id DESC);

      CREATE TABLE IF NOT EXISTS energy_history (
        id TEXT NOT NULL,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        device_id TEXT NOT NULL,
        device_name TEXT NOT NULL,
        timestamp TEXT NOT NULL,
        watt REAL NOT NULL,
        kwh_total REAL,
        PRIMARY KEY (user_id, id)
      );
      CREATE INDEX IF NOT EXISTS idx_energy_history_user_ts ON energy_history(user_id, timestamp ASC, id ASC);
      CREATE INDEX IF NOT EXISTS idx_energy_history_user_dev_ts ON energy_history(user_id, device_id, timestamp ASC);
      `);
    }

    if (currentVersion === 2) {
      db.exec(`
      CREATE TABLE IF NOT EXISTS activity_history_v3 (
        id TEXT NOT NULL,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        timestamp TEXT NOT NULL,
        device_or_place TEXT NOT NULL,
        room_name TEXT NOT NULL,
        source TEXT NOT NULL,
        source_detail TEXT NOT NULL,
        status_label TEXT NOT NULL,
        badge_tone TEXT NOT NULL,
        traceparent TEXT,
        PRIMARY KEY (user_id, id)
      );
      INSERT OR IGNORE INTO activity_history_v3 SELECT * FROM activity_history;
      DROP TABLE activity_history;
      ALTER TABLE activity_history_v3 RENAME TO activity_history;
      CREATE INDEX IF NOT EXISTS idx_activity_history_user_ts ON activity_history(user_id, timestamp DESC, id DESC);

      CREATE TABLE IF NOT EXISTS energy_history_v3 (
        id TEXT NOT NULL,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        device_id TEXT NOT NULL,
        device_name TEXT NOT NULL,
        timestamp TEXT NOT NULL,
        watt REAL NOT NULL,
        kwh_total REAL,
        PRIMARY KEY (user_id, id)
      );
      INSERT OR IGNORE INTO energy_history_v3 SELECT * FROM energy_history;
      DROP TABLE energy_history;
      ALTER TABLE energy_history_v3 RENAME TO energy_history;
      CREATE INDEX IF NOT EXISTS idx_energy_history_user_ts ON energy_history(user_id, timestamp ASC, id ASC);
      CREATE INDEX IF NOT EXISTS idx_energy_history_user_dev_ts ON energy_history(user_id, device_id, timestamp ASC);
      `);
    }

    if (currentVersion < 4) {
      db.exec(`
      CREATE TABLE IF NOT EXISTS dashboard_history_sources (
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        source_key TEXT NOT NULL,
        target_type TEXT NOT NULL,
        target_id TEXT NOT NULL,
        property TEXT NOT NULL,
        endpoint TEXT NOT NULL DEFAULT '',
        PRIMARY KEY (user_id, source_key)
      );
      `);
    }

    db.exec(`PRAGMA user_version = ${BACKEND_SCHEMA_VERSION};`);
    db.exec('COMMIT;');
  } catch (error) {
    try { db.exec('ROLLBACK;'); } catch { /* ignore rollback failure */ }
    throw error;
  }
  } catch (error) {
    try { db.close(); } catch { /* ignore close failure */ }
    throw error;
  }

  secureSqliteStorage(dbPath);
  return db;
}
