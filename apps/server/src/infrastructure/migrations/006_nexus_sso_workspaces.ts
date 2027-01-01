import type { SqlMigration } from '../PostgresDatabase.ts';

export const migration006NexusSsoWorkspaces: SqlMigration = {
  version: 6,
  name: 'nexus_sso_workspaces',
  sql: `
    ALTER TABLE users ALTER COLUMN password_hash DROP NOT NULL;

    CREATE TABLE IF NOT EXISTS user_identities (
      provider_iss TEXT NOT NULL,
      provider_sub TEXT NOT NULL,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY (provider_iss, provider_sub)
    );
    CREATE INDEX IF NOT EXISTS idx_user_identities_user_id ON user_identities(user_id);

    ALTER TABLE workspaces ADD COLUMN IF NOT EXISTS name TEXT NOT NULL DEFAULT 'Personal Workspace';

    CREATE TABLE IF NOT EXISTS workspace_members (
      workspace_id TEXT NOT NULL REFERENCES workspaces(user_id) ON DELETE CASCADE,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      role TEXT NOT NULL CHECK (role IN ('owner', 'collaborator')),
      joined_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY (workspace_id, user_id)
    );
    CREATE INDEX IF NOT EXISTS idx_workspace_members_user_id ON workspace_members(user_id);

    INSERT INTO workspace_members (workspace_id, user_id, role)
    SELECT user_id, user_id, 'owner' FROM workspaces
    ON CONFLICT DO NOTHING;

    CREATE TABLE IF NOT EXISTS workspace_invitations (
      id TEXT PRIMARY KEY,
      workspace_id TEXT NOT NULL REFERENCES workspaces(user_id) ON DELETE CASCADE,
      invited_by_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      recipient_email TEXT NOT NULL,
      token_hash TEXT NOT NULL UNIQUE,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      expires_at TIMESTAMPTZ NOT NULL,
      accepted_at TIMESTAMPTZ,
      accepted_by_user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
      revoked_at TIMESTAMPTZ
    );
    CREATE INDEX IF NOT EXISTS idx_workspace_invitations_workspace ON workspace_invitations(workspace_id);
    CREATE INDEX IF NOT EXISTS idx_workspace_invitations_recipient ON workspace_invitations(lower(recipient_email));

    ALTER TABLE cloud_mqtt_config DROP CONSTRAINT IF EXISTS cloud_mqtt_config_id_check;
    ALTER TABLE cloud_mqtt_config DROP CONSTRAINT IF EXISTS cloud_mqtt_config_pkey;
    ALTER TABLE cloud_mqtt_config ADD COLUMN IF NOT EXISTS workspace_id TEXT REFERENCES workspaces(user_id) ON DELETE CASCADE;
    UPDATE cloud_mqtt_config SET workspace_id = owner_id WHERE workspace_id IS NULL AND owner_id IS NOT NULL;
    DELETE FROM cloud_mqtt_config WHERE workspace_id IS NULL;
    ALTER TABLE cloud_mqtt_config DROP COLUMN IF EXISTS id;
    ALTER TABLE cloud_mqtt_config ADD PRIMARY KEY (workspace_id);

    DELETE FROM refresh_tokens;
    DELETE FROM sessions;
  `,
};
