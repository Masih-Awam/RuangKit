import type { SqlMigration } from '../PostgresDatabase.ts';

export const migration005SessionFamilyId: SqlMigration = {
  version: 5,
  name: 'session_family_id',
  sql: `
    ALTER TABLE sessions ADD COLUMN IF NOT EXISTS family_id TEXT;
    CREATE INDEX IF NOT EXISTS idx_sessions_family_id ON sessions(family_id);
    -- Invalidate legacy pre-upgrade access sessions that lack a refresh family_id
    -- so they cannot remain immune to family revocation.
    DELETE FROM sessions WHERE family_id IS NULL;
  `,
};
