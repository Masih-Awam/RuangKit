import type { SqlMigration } from '../PostgresDatabase.ts';

export const migration004CoreLogsMetadata: SqlMigration = {
  version: 4,
  name: 'core_logs_metadata',
  sql: `
    ALTER TABLE core_logs
      ADD COLUMN IF NOT EXISTS module TEXT NOT NULL DEFAULT 'system',
      ADD COLUMN IF NOT EXISTS device_id TEXT,
      ADD COLUMN IF NOT EXISTS traceparent TEXT;

    ALTER TABLE activity_history
      ADD COLUMN IF NOT EXISTS badge_tone TEXT;
  `,
};
