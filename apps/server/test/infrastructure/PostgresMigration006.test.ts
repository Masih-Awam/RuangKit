import crypto from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PostgresDatabase } from '../../src/infrastructure/PostgresDatabase.ts';
import { resolvePostgresConfig } from '../../src/infrastructure/PostgresConfig.ts';
import { ALL_MIGRATIONS } from '../../src/infrastructure/migrations/index.ts';
import { PostgresCloudMqttRepository } from '../../src/infrastructure/PostgresRepositories.ts';
import { SecretStore } from '../../src/infrastructure/SecretStore.ts';

const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL;

describe.skipIf(!TEST_DATABASE_URL)('PostgreSQL Migration 006 (nexus_sso_workspaces)', () => {
  const dbName = `test_mig006_${crypto.randomBytes(4).toString('hex')}`;
  let db: PostgresDatabase;

  const buildDbUrl = (name: string) => {
    const parsed = new URL(TEST_DATABASE_URL!);
    parsed.pathname = `/${name}`;
    return parsed.toString();
  };

  beforeAll(async () => {
    const setupDb = new PostgresDatabase(resolvePostgresConfig({ DATABASE_URL: TEST_DATABASE_URL }));
    await setupDb.query(`CREATE DATABASE ${dbName}`);
    await setupDb.close();

    db = new PostgresDatabase(resolvePostgresConfig({ DATABASE_URL: buildDbUrl(dbName) }));
  });

  afterAll(async () => {
    if (db) await db.close();
    if (TEST_DATABASE_URL) {
      const cleanupDb = new PostgresDatabase(resolvePostgresConfig({ DATABASE_URL: TEST_DATABASE_URL }));
      try {
        await cleanupDb.query(`DROP DATABASE IF EXISTS ${dbName} WITH (FORCE)`);
      } catch (err) {
        console.error(`Failed to clean up temporary test database ${dbName}:`, err);
        throw err;
      } finally {
        await cleanupDb.close();
      }
    }
  });

  it('migrates legacy schema 001-005 fixture data cleanly to 006 multi-workspace schema', async () => {
    await db.runMigrations(ALL_MIGRATIONS.slice(0, 5));

    // Seed legacy 005 data
    await db.query(
      `INSERT INTO users (id, name, email, password_hash, role) VALUES
       ('usr-mig-1', 'Legacy One', 'one@example.com', 'salt:hash1', 'Administrator'),
       ('usr-mig-2', 'Legacy Two', 'two@example.com', 'salt:hash2', 'Member')`
    );
    await db.query(
      `INSERT INTO workspaces (user_id, state_json, updated_at) VALUES
       ('usr-mig-1', '{}', NOW()),
       ('usr-mig-2', '{}', NOW())`
    );
    await db.query(
      `INSERT INTO sessions (token_hash, user_id, created_at, expires_at) VALUES ('tok-1', 'usr-mig-1', 1, 9999999999999)`
    );
    await db.query(
      `INSERT INTO cloud_mqtt_config (id, owner_id, broker_url, username, password, client_group, use_shared_sub, updated_at)
       VALUES (1, 'usr-mig-1', 'mqtts://legacy.example.com:8883', '', '', 'grp-1', TRUE, NOW())`
    );

    // Apply migration 006
    await db.runMigrations(ALL_MIGRATIONS);

    // Legacy sessions were cleared
    const sessCount = await db.query<{ c: string }>('SELECT COUNT(*)::text AS c FROM sessions');
    expect(Number(sessCount.rows[0]?.c)).toBe(0);

    // Owners were backfilled into workspace_members
    const owners = await db.query<{ workspace_id: string; user_id: string; role: string }>(
      'SELECT workspace_id, user_id, role FROM workspace_members ORDER BY workspace_id'
    );
    expect(owners.rows).toEqual([
      { workspace_id: 'usr-mig-1', user_id: 'usr-mig-1', role: 'owner' },
      { workspace_id: 'usr-mig-2', user_id: 'usr-mig-2', role: 'owner' },
    ]);

    // cloud_mqtt_config is now keyed by workspace_id and supports multiple independent workspaces
    const cloudMqttRepo = new PostgresCloudMqttRepository(db, new SecretStore());
    await cloudMqttRepo.save({
      ownerId: 'usr-mig-2',
      brokerUrl: 'mqtts://ws2.example.com:8883',
      username: 'u2',
      password: 'p2',
      clientGroup: 'grp-2',
      useSharedSub: false,
      updatedAt: new Date().toISOString(),
    });
    const allConfigs = await cloudMqttRepo.listAll();
    expect(allConfigs.map((c) => c.ownerId).sort()).toEqual(['usr-mig-1', 'usr-mig-2']);
  });
});
