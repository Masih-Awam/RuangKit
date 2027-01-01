import type { SqlMigration } from '../PostgresDatabase.ts';

export const migration005SessionFamilyId: SqlMigration = {
  version: 5,
  name: 'session_family_id',
  sql: `
    ALTER TABLE sessions ADD COLUMN IF NOT EXISTS family_id TEXT;
    CREATE INDEX IF NOT EXISTS idx_sessions_family_id ON sessions(family_id);
  `,
};
