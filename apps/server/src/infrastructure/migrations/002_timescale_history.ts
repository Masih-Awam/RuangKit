import type { SqlMigration } from '../PostgresDatabase.js';

export const migration002TimescaleHistory: SqlMigration = {
  version: 2,
  name: 'timescale_history_hypertables',
  sql: `
    CREATE TABLE IF NOT EXISTS sensor_history_hourly (
      bucket_time TIMESTAMPTZ NOT NULL,
      owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      source_key TEXT NOT NULL,
      value_avg DOUBLE PRECISION,
      value_min DOUBLE PRECISION,
      value_max DOUBLE PRECISION,
      value_last DOUBLE PRECISION,
      sample_count INTEGER NOT NULL DEFAULT 0,
      unit TEXT NOT NULL DEFAULT '',
      PRIMARY KEY (bucket_time, owner_id, source_key)
    );

    SELECT create_hypertable('sensor_history_hourly', 'bucket_time', chunk_time_interval => INTERVAL '7 days', if_not_exists => TRUE);
    SELECT create_hypertable('energy_history', 'bucket_time', chunk_time_interval => INTERVAL '7 days', if_not_exists => TRUE);
    SELECT create_hypertable('activity_history', 'bucket_time', chunk_time_interval => INTERVAL '7 days', if_not_exists => TRUE);

    CREATE INDEX IF NOT EXISTS idx_sensor_history_owner_source_time
      ON sensor_history_hourly (owner_id, source_key, bucket_time DESC);
    CREATE INDEX IF NOT EXISTS idx_energy_history_owner_source_time
      ON energy_history (owner_id, source_key, bucket_time DESC);
    CREATE INDEX IF NOT EXISTS idx_activity_history_owner_time
      ON activity_history (owner_id, bucket_time DESC);

    SELECT add_retention_policy('sensor_history_hourly', INTERVAL '90 days', if_not_exists => TRUE);
    SELECT add_retention_policy('energy_history', INTERVAL '90 days', if_not_exists => TRUE);
    SELECT add_retention_policy('activity_history', INTERVAL '30 days', if_not_exists => TRUE);
  `,
};
