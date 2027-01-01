import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PostgresDatabase } from '../../src/infrastructure/PostgresDatabase.ts';
import { resolvePostgresConfig } from '../../src/infrastructure/PostgresConfig.ts';
import { ALL_MIGRATIONS } from '../../src/infrastructure/migrations/index.ts';
import { PostgresCloudMqttRepository, PostgresUserRepository, PostgresWorkspaceRepository } from '../../src/infrastructure/PostgresRepositories.ts';
import { JwksService } from '../../src/infrastructure/JwksService.ts';
import { SecretStore } from '../../src/infrastructure/SecretStore.ts';
import { createInitialAppState } from '../../src/domain/workspaceFactory.ts';

const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL?.trim();
const TEST_PG_CONTAINER = process.env.TEST_PG_CONTAINER?.trim();

describe.skipIf(!TEST_DATABASE_URL || !TEST_PG_CONTAINER)('PostgreSQL native pg_dump / pg_restore roundtrip', () => {
  let tmpDir: string;
  let liveDb: PostgresDatabase;
  let expectedKid = '';
  const suffix = `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  const liveDbName = `rk_bak_live_${suffix}`;
  const stagedDbName = `rk_bak_staged_${suffix}`;
  const secretKey = crypto.randomBytes(32).toString('base64');
  const secrets = new SecretStore(secretKey);
  const cliPath = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../../scripts/pg-backup.mjs');

  const buildDbUrl = (dbName: string) => {
    const parsed = new URL(TEST_DATABASE_URL!);
    parsed.pathname = `/${dbName}`;
    return parsed.toString();
  };

  beforeAll(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rk-pg-bak-e2e-'));
    const adminDb = new PostgresDatabase(resolvePostgresConfig({ DATABASE_URL: TEST_DATABASE_URL }));
    await adminDb.query(`CREATE DATABASE ${liveDbName}`);
    await adminDb.query(`CREATE DATABASE ${stagedDbName}`);
    await adminDb.close();

    liveDb = new PostgresDatabase(resolvePostgresConfig({ DATABASE_URL: buildDbUrl(liveDbName) }));
    await liveDb.runMigrations(ALL_MIGRATIONS);

    const users = new PostgresUserRepository(liveDb);
    const workspaces = new PostgresWorkspaceRepository(liveDb);
    const mqtt = new PostgresCloudMqttRepository(liveDb, secrets);

    await users.save({ id: 'u-bak', name: 'Backup User', email: 'bak@example.com', passwordHash: 'h', role: 'Administrator' });
    await workspaces.set('u-bak', createInitialAppState({ name: 'Backup User', email: 'bak@example.com' }, []));
    await mqtt.save({
      ownerId: 'u-bak',
      brokerUrl: 'mqtts://broker.example.com:8883',
      username: 'mqtt-u',
      password: 'mqtt-secret-password',
      clientGroup: 'cg',
      useSharedSub: true,
      updatedAt: new Date().toISOString(),
    });
    const jwks = await JwksService.create(undefined, liveDb, secrets);
    expectedKid = jwks.getJwks().keys[0]?.kid ?? '';
  });

  afterAll(async () => {
    if (liveDb) await liveDb.close();
    if (TEST_DATABASE_URL) {
      const adminDb = new PostgresDatabase(resolvePostgresConfig({ DATABASE_URL: TEST_DATABASE_URL }));
      try {
        await adminDb.query(`DROP DATABASE IF EXISTS ${liveDbName} WITH (FORCE)`);
        await adminDb.query(`DROP DATABASE IF EXISTS ${stagedDbName} WITH (FORCE)`);
      } catch (err) {
        console.error(`Failed to clean up temporary backup/restore test databases (${liveDbName}, ${stagedDbName}):`, err);
        throw err;
      } finally {
        await adminDb.close();
      }
    }
    if (tmpDir) fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('dumps live DB, rejects non-empty target & wrong key, and restores cleanly with broker/JWKS readback', async () => {
    const outDir = path.join(tmpDir, 'dumps');
    const backupRes = spawnSync(
      'node',
      [cliPath, 'backup', '--database-url', buildDbUrl(liveDbName), '--out-dir', outDir, '--container', TEST_PG_CONTAINER!],
      { encoding: 'utf8' }
    );
    expect(backupRes.status).toBe(0);
    const dumpFile = fs.readdirSync(outDir).find((f) => f.endsWith('.dump'))!;
    expect(dumpFile).toBeTruthy();
    const dumpPath = path.join(outDir, dumpFile);

    // 1. Reject non-empty target (live DB)
    const nonEmptyRes = spawnSync(
      'node',
      [cliPath, 'restore', '--dump', dumpPath, '--staged-url', buildDbUrl(liveDbName), '--live-url', buildDbUrl(stagedDbName), '--container', TEST_PG_CONTAINER!],
      { encoding: 'utf8', env: { ...process.env, RUANGKIT_SECRET_KEY: secretKey } }
    );
    expect(nonEmptyRes.status).not.toBe(0);
    expect(nonEmptyRes.stderr).toMatch(/not empty/i);

    // 2. Reject wrong RUANGKIT_SECRET_KEY cryptographically on fresh staged DB
    const wrongKey = crypto.randomBytes(32).toString('base64');
    const wrongKeyRes = spawnSync(
      'node',
      [cliPath, 'restore', '--dump', dumpPath, '--staged-url', buildDbUrl(stagedDbName), '--live-url', buildDbUrl(liveDbName), '--container', TEST_PG_CONTAINER!],
      { encoding: 'utf8', env: { ...process.env, RUANGKIT_SECRET_KEY: wrongKey } }
    );
    expect(wrongKeyRes.status).not.toBe(0);
    expect(wrongKeyRes.stderr).toMatch(/Unsupported state or unable to authenticate data/i);

    // Recreate clean staged DB for successful restore
    const adminDb = new PostgresDatabase(resolvePostgresConfig({ DATABASE_URL: TEST_DATABASE_URL }));
    await adminDb.query(`DROP DATABASE IF EXISTS ${stagedDbName} WITH (FORCE)`);
    await adminDb.query(`CREATE DATABASE ${stagedDbName}`);
    await adminDb.close();

    // 3. Successful restore with matching key + repository/JWKS readback
    const okRes = spawnSync(
      'node',
      [cliPath, 'restore', '--dump', dumpPath, '--staged-url', buildDbUrl(stagedDbName), '--live-url', buildDbUrl(liveDbName), '--container', TEST_PG_CONTAINER!],
      { encoding: 'utf8', env: { ...process.env, RUANGKIT_SECRET_KEY: secretKey } }
    );
    expect(okRes.status).toBe(0);
    const parsed = JSON.parse(okRes.stdout) as { ok: boolean; usersCount: number; workspacesCount: number; schemaVersion: number };
    expect(parsed.ok).toBe(true);
    expect(parsed.usersCount).toBe(1);
    expect(parsed.workspacesCount).toBe(1);
    expect(parsed.schemaVersion).toBe(ALL_MIGRATIONS.length);

    const stagedDb = new PostgresDatabase(resolvePostgresConfig({ DATABASE_URL: buildDbUrl(stagedDbName) }));
    try {
      const restoredMqtt = await new PostgresCloudMqttRepository(stagedDb, secrets).get();
      expect(restoredMqtt?.username).toBe('mqtt-u');
      expect(restoredMqtt?.password).toBe('mqtt-secret-password');
      const restoredJwks = await JwksService.create(undefined, stagedDb, secrets);
      expect(restoredJwks.getJwks().keys[0]?.kid).toBe(expectedKid);
    } finally {
      await stagedDb.close();
    }
  }, 45_000);
});
