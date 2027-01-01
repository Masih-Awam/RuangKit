import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { migrateSqliteToPostgres, parseMigrateArgs } from '../migrate-sqlite-to-pg.mjs';

function makeRksec(plaintext, keyBuf) {
  const nonce = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', keyBuf, nonce);
  const enc = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `rksec:v1:${nonce.toString('base64url')}:${tag.toString('base64url')}:${enc.toString('base64url')}`;
}

test('parseMigrateArgs defaults to dry-run, requires source + target, and rejects --apply + --dry-run', () => {
  assert.throws(() => parseMigrateArgs([]), /--source/);
  assert.throws(() => parseMigrateArgs(['--source', '/tmp/a.db']), /--target/);
  assert.throws(
    () => parseMigrateArgs(['--source', '/tmp/a.db', '--target', 'postgresql://localhost/db', '--apply', '--dry-run']),
    /cannot be used together/
  );
  const parsed = parseMigrateArgs(['--source', '/tmp/a.db', '--target', 'postgresql://localhost/db']);
  assert.equal(parsed.dryRun, true);
  assert.equal(parsed.apply, false);
});

test('migrateSqliteToPostgres rejects Core SQLite DB, newer schema, corrupt JSON, wrong key, and supports WAL dry-run', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rk-mig-'));
  try {
    const coreDbPath = path.join(tmpDir, 'core.db');
    const coreDb = new DatabaseSync(coreDbPath);
    coreDb.exec('CREATE TABLE zigbee_devices (id TEXT PRIMARY KEY);');
    coreDb.close();

    await assert.rejects(
      () => migrateSqliteToPostgres({ source: coreDbPath, target: 'postgresql://localhost/db', apply: false, dryRun: true }),
      /Core SQLite/
    );

    const newerDbPath = path.join(tmpDir, 'newer.db');
    const newerDb = new DatabaseSync(newerDbPath);
    newerDb.exec('PRAGMA user_version = 99; CREATE TABLE users (id TEXT PRIMARY KEY, name TEXT, email TEXT, password_hash TEXT, role TEXT); CREATE TABLE workspaces (user_id TEXT PRIMARY KEY, state_json TEXT, updated_at TEXT);');
    newerDb.close();
    await assert.rejects(
      () => migrateSqliteToPostgres({ source: newerDbPath, target: 'postgresql://localhost/db', apply: false, dryRun: true }),
      /Unsupported newer SQLite schema version/
    );

    const keyBuf = crypto.randomBytes(32);
    const keyB64 = keyBuf.toString('base64');
    const wrongKeyB64 = crypto.randomBytes(32).toString('base64');
    const { privateKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
    const privJwkJson = JSON.stringify(privateKey.export({ format: 'jwk' }));

    const webDbPath = path.join(tmpDir, 'web.db');
    const webDb = new DatabaseSync(webDbPath);
    webDb.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA user_version = 4;
      CREATE TABLE users (id TEXT PRIMARY KEY, name TEXT, email TEXT, password_hash TEXT, role TEXT);
      CREATE TABLE workspaces (user_id TEXT PRIMARY KEY, state_json TEXT, updated_at TEXT);
      CREATE TABLE core_nodes (id TEXT PRIMARY KEY, owner_id TEXT, name TEXT, url TEXT, token TEXT, core_key TEXT, transport_mode TEXT, created_at TEXT, updated_at TEXT);
      CREATE TABLE jwks_keys (kid TEXT PRIMARY KEY, private_jwk TEXT, created_at INTEGER);
      CREATE TABLE sessions (token_hash TEXT PRIMARY KEY, user_id TEXT);
      CREATE TABLE energy_history (id INTEGER PRIMARY KEY, user_id TEXT);
      INSERT INTO users VALUES ('u1', 'Admin', 'ADMIN@example.com', 'hash', 'Administrator');
      INSERT INTO workspaces VALUES ('u1', '{"homes":[],"rooms":[],"devices":[]}', '2027-01-01T00:00:00Z');
      INSERT INTO sessions VALUES ('s1', 'u1');
      INSERT INTO energy_history VALUES (1, 'u1');
    `);
    webDb.prepare('INSERT INTO core_nodes VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)').run(
      'c1', '', 'Core 1', 'https://core.example.com', makeRksec('core-secret', keyBuf), 'ck1', 'http', '2027-01-01T00:00:00Z', '2027-01-01T00:00:00Z'
    );
    webDb.prepare('INSERT INTO jwks_keys VALUES (?, ?, ?)').run(
      'kid-1', makeRksec(privJwkJson, keyBuf), Date.now()
    );
    webDb.close();

    // Wrong key must fail in dry-run before any writes
    await assert.rejects(
      () => migrateSqliteToPostgres({ source: webDbPath, target: 'postgresql://localhost/db', secretKey: wrongKeyB64, apply: false, dryRun: true }),
      /Unsupported state or unable to authenticate data|rksec/i
    );

    const dry = await migrateSqliteToPostgres({
      source: webDbPath,
      target: 'postgresql://localhost/db',
      secretKey: keyB64,
      apply: false,
      dryRun: true,
    });
    assert.equal(dry.dryRun, true);
    assert.equal(dry.sourceSchemaVersion, 4);
    assert.equal(dry.counts.users, 1);
    assert.equal(dry.counts.workspaces, 1);
    assert.equal(dry.counts.coreNodes, 1);
    assert.equal(dry.counts.jwksKeys, 1);
    assert.equal(dry.excluded.sessions.count, 1);
    assert.equal(dry.excluded.legacyEnergyRows.count, 1);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
