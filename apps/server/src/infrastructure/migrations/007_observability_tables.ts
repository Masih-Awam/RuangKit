import type { SqlMigration } from '../PostgresDatabase.ts';

export const migration007ObservabilityTables: SqlMigration = {
  version: 7,
  name: 'observability_hypertables',
  sql: `
    CREATE TABLE IF NOT EXISTS observability_logs (
      occurred_at TIMESTAMPTZ NOT NULL,
      ingested_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      event_id TEXT NOT NULL,
      severity TEXT NOT NULL CHECK (severity IN ('debug', 'info', 'warn', 'error', 'fatal')),
      source TEXT NOT NULL CHECK (source IN ('app', 'http', 'ws', 'job', 'mqtt', 'core', 'nexus', 'browser')),
      event_name TEXT NOT NULL,
      message TEXT NOT NULL,
      error_type TEXT,
      cause_chain JSONB,
      stack TEXT,
      trace_id TEXT,
      span_id TEXT,
      parent_span_id TEXT,
      traceparent TEXT,
      request_id TEXT,
      workspace_id TEXT,
      actor_user_id TEXT,
      scope TEXT NOT NULL CHECK (scope IN ('workspace', 'actor', 'operator')),
      method TEXT,
      route_template TEXT,
      status INTEGER,
      duration_ms INTEGER,
      core_id TEXT,
      metadata JSONB,
      origin_label TEXT NOT NULL DEFAULT 'app' CHECK (origin_label IN ('app', 'core_event', 'browser_untrusted')),
      dedupe_key TEXT,
      PRIMARY KEY (occurred_at, event_id)
    );

    SELECT create_hypertable(
      'observability_logs',
      'occurred_at',
      chunk_time_interval => INTERVAL '1 day',
      if_not_exists => TRUE
    );

    CREATE INDEX IF NOT EXISTS idx_observability_logs_ws_time
      ON observability_logs (workspace_id, occurred_at DESC, event_id DESC);
    CREATE INDEX IF NOT EXISTS idx_observability_logs_trace_time
      ON observability_logs (trace_id, occurred_at DESC)
      WHERE trace_id IS NOT NULL;
    CREATE INDEX IF NOT EXISTS idx_observability_logs_actor_time
      ON observability_logs (actor_user_id, occurred_at DESC)
      WHERE scope = 'actor';
    CREATE UNIQUE INDEX IF NOT EXISTS idx_observability_logs_dedupe
      ON observability_logs (occurred_at, workspace_id, dedupe_key)
      WHERE dedupe_key IS NOT NULL;

    SELECT add_retention_policy('observability_logs', INTERVAL '7 days', if_not_exists => TRUE);

    CREATE TABLE IF NOT EXISTS observability_spans (
      started_at TIMESTAMPTZ NOT NULL,
      ended_at TIMESTAMPTZ NOT NULL,
      span_id TEXT NOT NULL,
      parent_span_id TEXT,
      trace_id TEXT NOT NULL,
      traceparent TEXT,
      workspace_id TEXT,
      actor_user_id TEXT,
      scope TEXT NOT NULL CHECK (scope IN ('workspace', 'actor', 'operator')),
      kind TEXT NOT NULL CHECK (kind IN ('http', 'auth', 'db', 'ws', 'job', 'core_http', 'mqtt', 'nexus')),
      name TEXT NOT NULL,
      status TEXT NOT NULL CHECK (status IN ('ok', 'error')),
      status_code INTEGER,
      duration_ms INTEGER NOT NULL,
      error_type TEXT,
      error_message TEXT,
      attributes JSONB,
      is_remote_observed BOOLEAN NOT NULL DEFAULT FALSE,
      PRIMARY KEY (started_at, span_id)
    );

    SELECT create_hypertable(
      'observability_spans',
      'started_at',
      chunk_time_interval => INTERVAL '1 day',
      if_not_exists => TRUE
    );

    CREATE INDEX IF NOT EXISTS idx_observability_spans_ws_time
      ON observability_spans (workspace_id, started_at DESC, span_id DESC);
    CREATE INDEX IF NOT EXISTS idx_observability_spans_trace_time
      ON observability_spans (trace_id, started_at ASC);

    SELECT add_retention_policy('observability_spans', INTERVAL '7 days', if_not_exists => TRUE);
  `,
};
