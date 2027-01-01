import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PostgresDatabase } from '../../src/infrastructure/PostgresDatabase.ts';
import { resolvePostgresConfig } from '../../src/infrastructure/PostgresConfig.ts';
import { ALL_MIGRATIONS } from '../../src/infrastructure/migrations/index.ts';
import { PostgresCoreRepository, PostgresUserRepository, PostgresWorkspaceRepository } from '../../src/infrastructure/PostgresRepositories.ts';
import { JwksService } from '../../src/infrastructure/JwksService.ts';
import { SecretStore } from '../../src/infrastructure/SecretStore.ts';
import { createInitialAppState } from '../../src/domain/workspaceFactory.ts';

const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL?.trim();

function makeRksec(plaintext: string, keyBuf: Buffer): string {
  const nonce = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', keyBuf, nonce);
  const enc = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `rksec:v1:${nonce.toString('base64url')}:${tag.toString('base64url')}:${enc.toString('base64url')}`;
}

describe.skipIf(!TEST_DATABASE_URL)('SQLite to PostgreSQL migration (real PostgreSQL)', () => {
  let db: PostgresDatabase;
  let tmpDir: string;
  const schemaName = `test_mig_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  let isolatedUrl = '';

  beforeAll(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rk-pg-mig-'));
    const setupDb = new PostgresDatabase(resolvePostgresConfig({ DATABASE_URL: TEST_DATABASE_URL }));
    await setupDb.query(`CREATE SCHEMA ${schemaName}`);
    await setupDb.close();

    const parsed = new URL(TEST_DATABASE_URL!);
    parsed.searchParams.set('options', `-c search_path=${schemaName},public`);
    isolatedUrl = parsed.toString();

    const config = resolvePostgresConfig({ DATABASE_URL: TEST_DATABASE_URL });
    db = new PostgresDatabase({ ...config, searchPath: schemaName });
    await db.runMigrations(ALL_MIGRATIONS);
  });

  afterAll(async () => {
    if (db) {
      await db.query(`DROP SCHEMA IF EXISTS ${schemaName} CASCADE`).catch(() => {});
      await db.close();
    }
    if (tmpDir) fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('migrates SQLite web DB to empty PostgreSQL target, preserves secrets & JWKS, and refuses repeat non-empty target', async () => {
    const keyBuf = crypto.randomBytes(32);
    const keyB64 = keyBuf.toString('base64');
    const { privateKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
    const privJwkJson = JSON.stringify({ ...privateKey.export({ format: 'jwk' }), kid: 'kid-mig' });
    const initial = createInitialAppState({ name: 'Migrated Admin', email: 'mig@example.com' }, []);

    const sqlitePath = path.join(tmpDir, 'legacy.db');
    const sqlite = new DatabaseSync(sqlitePath);
    sqlite.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA user_version = 4;
      CREATE TABLE users (id TEXT PRIMARY KEY, name TEXT, email TEXT, password_hash TEXT, role TEXT);
      CREATE TABLE workspaces (user_id TEXT PRIMARY KEY, state_json TEXT, updated_at TEXT);
      CREATE TABLE core_nodes (id TEXT PRIMARY KEY, owner_id TEXT, name TEXT, url TEXT, token TEXT, core_key TEXT, transport_mode TEXT, created_at TEXT, updated_at TEXT);
      CREATE TABLE jwks_keys (kid TEXT PRIMARY KEY, private_jwk TEXT, created_at INTEGER);
    `);
    sqlite.prepare('INSERT INTO users VALUES (?, ?, ?, ?, ?)').run('u-mig', 'Migrated Admin', 'MIG@example.com', 'hash123', 'Administrator');
    sqlite.prepare('INSERT INTO workspaces VALUES (?, ?, ?)').run('u-mig', JSON.stringify(initial), '2027-01-01T00:00:00Z');
    sqlite.prepare('INSERT INTO core_nodes VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)').run(
      'c-mig', 'u-mig', 'Core Mig', 'https://core.example.com', makeRksec('mig-token', keyBuf), 'ck_mig', 'http', '2027-01-01T00:00:00Z', '2027-01-01T00:00:00Z'
    );
    sqlite.prepare('INSERT INTO jwks_keys VALUES (?, ?, ?)').run('kid-mig', makeRksec(privJwkJson, keyBuf), Date.now());
    sqlite.close();

    const cliPath = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../../scripts/migrate-sqlite-to-pg.mjs');
    const applyRes = spawnSync(
      'node',
      [cliPath, '--source', sqlitePath, '--target', isolatedUrl, '--secret-key', keyB64, '--apply'],
      { encoding: 'utf8' }
    );
    expect(applyRes.status).toBe(0);
    const result = JSON.parse(applyRes.stdout) as { counts: { users: number; workspaces: number; coreNodes: number; jwksKeys: number } };
    expect(result.counts.users).toBe(1);
    expect(result.counts.workspaces).toBe(1);
    expect(result.counts.coreNodes).toBe(1);
    expect(result.counts.jwksKeys).toBe(1);

    const secrets = new SecretStore(keyB64);
    const user = await new PostgresUserRepository(db).findByEmail('mig@example.com');
    expect(user?.id).toBe('u-mig');
    const ws = await new PostgresWorkspaceRepository(db).get('u-mig');
    expect(ws?.profile.email).toBe('mig@example.com');
    const core = await new PostgresCoreRepository(db, secrets).findById('c-mig');
    expect(core?.token).toBe('mig-token');

    const jwks = await JwksService.create(undefined, db, secrets);
    expect(jwks.getJwks().keys[0]?.kid).toBe('kid-mig');

    // Repeat invocation must refuse non-empty target
    const repeatRes = spawnSync(
      'node',
      [cliPath, '--source', sqlitePath, '--target', isolatedUrl, '--secret-key', keyB64, '--apply'],
      { encoding: 'utf8' }
    );
    expect(repeatRes.status).not.toBe(0);
    expect(repeatRes.stderr).toMatch(/is not empty/);
  });
});
