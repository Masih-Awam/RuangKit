import type { SqlMigration } from '../PostgresDatabase.ts';

export const migration003HistorySelectionRevision: SqlMigration = {
  version: 3,
  name: 'history_selection_revision',
  sql: `
    CREATE TABLE IF NOT EXISTS dashboard_history_revisions (
      owner_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
      revision BIGINT NOT NULL DEFAULT 1,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `,
};
