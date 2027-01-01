import type { SqlMigration } from '../PostgresDatabase.ts';

export const migration001InitialSchema: SqlMigration = {
  version: 1,
  name: 'initial_schema',
  sql: `
    CREATE EXTENSION IF NOT EXISTS timescaledb;

    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      email TEXT NOT NULL UNIQUE,
      password_hash TEXT NOT NULL,
      role TEXT NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS sessions (
      token_hash TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      created_at BIGINT NOT NULL,
      expires_at BIGINT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_sessions_user_id ON sessions(user_id);
    CREATE INDEX IF NOT EXISTS idx_sessions_expires_at ON sessions(expires_at);

    CREATE TABLE IF NOT EXISTS refresh_tokens (
      token_hash TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      family_id TEXT NOT NULL,
      created_at BIGINT NOT NULL,
      expires_at BIGINT NOT NULL,
      rotated_at BIGINT,
      revoked_at BIGINT,
      replaced_by TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_refresh_tokens_family_id ON refresh_tokens(family_id);
    CREATE INDEX IF NOT EXISTS idx_refresh_tokens_user_id ON refresh_tokens(user_id);
    CREATE INDEX IF NOT EXISTS idx_refresh_tokens_expires_at ON refresh_tokens(expires_at);

    CREATE TABLE IF NOT EXISTS workspaces (
      user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
      state_json JSONB NOT NULL,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS core_nodes (
      id TEXT PRIMARY KEY,
      owner_id TEXT REFERENCES users(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      url TEXT NOT NULL,
      token TEXT NOT NULL,
      core_key TEXT NOT NULL DEFAULT '',
      transport_mode TEXT NOT NULL DEFAULT 'local',
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS idx_core_nodes_owner_id ON core_nodes(owner_id);

    CREATE TABLE IF NOT EXISTS cloud_mqtt_config (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      owner_id TEXT REFERENCES users(id) ON DELETE SET NULL,
      broker_url TEXT NOT NULL,
      username TEXT NOT NULL DEFAULT '',
      password TEXT NOT NULL DEFAULT '',
      client_group TEXT NOT NULL DEFAULT '',
      use_shared_sub BOOLEAN NOT NULL DEFAULT FALSE,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS core_logs (
      id BIGSERIAL PRIMARY KEY,
      core_id TEXT NOT NULL REFERENCES core_nodes(id) ON DELETE CASCADE,
      level TEXT NOT NULL,
      message TEXT NOT NULL,
      timestamp TIMESTAMPTZ NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_core_logs_core_id_ts ON core_logs(core_id, timestamp DESC);

    CREATE TABLE IF NOT EXISTS trace_errors (
      id BIGSERIAL PRIMARY KEY,
      trace_id TEXT NOT NULL,
      traceparent TEXT,
      user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
      source TEXT NOT NULL,
      location TEXT NOT NULL,
      status INTEGER NOT NULL,
      error_message TEXT NOT NULL,
      stack TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS idx_trace_errors_trace_id ON trace_errors(trace_id);
    CREATE INDEX IF NOT EXISTS idx_trace_errors_created_at ON trace_errors(created_at DESC);

    CREATE TABLE IF NOT EXISTS jwks_keys (
      kid TEXT PRIMARY KEY,
      alg TEXT NOT NULL,
      public_jwk JSONB NOT NULL,
      private_jwk TEXT NOT NULL,
      created_at BIGINT NOT NULL,
      expires_at BIGINT,
      is_active BOOLEAN NOT NULL DEFAULT FALSE
    );
    CREATE INDEX IF NOT EXISTS idx_jwks_keys_active ON jwks_keys(is_active, created_at DESC);

    CREATE TABLE IF NOT EXISTS dashboard_history_sources (
      id BIGSERIAL PRIMARY KEY,
      owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      source_key TEXT NOT NULL,
      target_type TEXT NOT NULL,
      core_id TEXT NOT NULL DEFAULT '',
      adapter_mode TEXT NOT NULL DEFAULT '',
      target_id TEXT NOT NULL,
      property_key TEXT NOT NULL,
      endpoint TEXT NOT NULL DEFAULT '',
      unit TEXT NOT NULL DEFAULT '',
      kind TEXT NOT NULL DEFAULT 'sensor',
      committed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      UNIQUE (owner_id, source_key)
    );
    CREATE INDEX IF NOT EXISTS idx_dashboard_history_sources_owner ON dashboard_history_sources(owner_id);

    CREATE TABLE IF NOT EXISTS activity_history (
      bucket_time TIMESTAMPTZ NOT NULL,
      owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      event_id TEXT NOT NULL,
      kind TEXT NOT NULL,
      title TEXT NOT NULL,
      detail TEXT NOT NULL DEFAULT '',
      outcome TEXT NOT NULL DEFAULT 'ok',
      trace_id TEXT,
      source_id TEXT,
      PRIMARY KEY (bucket_time, owner_id, event_id)
    );

    CREATE TABLE IF NOT EXISTS energy_history (
      bucket_time TIMESTAMPTZ NOT NULL,
      owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      source_key TEXT NOT NULL,
      watts_avg DOUBLE PRECISION,
      watts_min DOUBLE PRECISION,
      watts_max DOUBLE PRECISION,
      watts_last DOUBLE PRECISION,
      kwh_delta DOUBLE PRECISION,
      counter_start DOUBLE PRECISION,
      counter_end DOUBLE PRECISION,
      sample_count INTEGER NOT NULL DEFAULT 0,
      has_reset BOOLEAN NOT NULL DEFAULT FALSE,
      has_gap BOOLEAN NOT NULL DEFAULT FALSE,
      PRIMARY KEY (bucket_time, owner_id, source_key)
    );
  `,
};
