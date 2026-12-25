import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export function openSqliteDatabase(dbPath: string): DatabaseSync {
  if (dbPath !== ':memory:') {
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  }

  const db = new DatabaseSync(dbPath);
  if (dbPath !== ':memory:') {
    db.exec('PRAGMA journal_mode = WAL;');
  }
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec('PRAGMA busy_timeout = 5000;');

  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      email TEXT NOT NULL UNIQUE,
      password_hash TEXT NOT NULL,
      role TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS sessions (
      token_hash TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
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
      state_json TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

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

  // Safe schema upgrades for existing SQLite files
  const safeMigrations = [
    `ALTER TABLE core_nodes ADD COLUMN owner_id TEXT NOT NULL DEFAULT ''`,
    `ALTER TABLE cloud_mqtt_config ADD COLUMN owner_id TEXT NOT NULL DEFAULT ''`,
    `ALTER TABLE core_logs ADD COLUMN owner_id TEXT NOT NULL DEFAULT ''`,
    `ALTER TABLE core_nodes ADD COLUMN core_key TEXT NOT NULL DEFAULT ''`,
    `ALTER TABLE core_nodes ADD COLUMN transport_mode TEXT NOT NULL DEFAULT 'http'`,
  ];
  for (const sql of safeMigrations) {
    try {
      db.exec(sql);
    } catch {
      // Column already exists
    }
  }

  return db;
}
