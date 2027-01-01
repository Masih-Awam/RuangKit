import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { migrateSqliteToPostgres, parseMigrateArgs } from '../migrate-sqlite-to-pg.mjs';

test('parseMigrateArgs defaults to dry-run and requires source + target', () => {
  assert.throws(() => parseMigrateArgs([]), /--source/);
  assert.throws(() => parseMigrateArgs(['--source', '/tmp/a.db']), /--target/);
  const parsed = parseMigrateArgs(['--source', '/tmp/a.db', '--target', 'postgresql://localhost/db']);
  assert.equal(parsed.dryRun, true);
  assert.equal(parsed.apply, false);
});

test('migrateSqliteToPostgres rejects Core SQLite DB and supports dry-run on Web DB', async () => {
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

    const webDbPath = path.join(tmpDir, 'web.db');
    const webDb = new DatabaseSync(webDbPath);
    webDb.exec(`
      CREATE TABLE users (id TEXT PRIMARY KEY, name TEXT, email TEXT, password_hash TEXT, role TEXT);
      CREATE TABLE workspaces (user_id TEXT PRIMARY KEY, state_json TEXT, updated_at TEXT);
      INSERT INTO users VALUES ('u1', 'Admin', 'admin@example.com', 'hash', 'Administrator');
      INSERT INTO workspaces VALUES ('u1', '{"homes":[],"rooms":[],"devices":[]}', '2027-01-01T00:00:00Z');
    `);
    webDb.close();

    const dry = await migrateSqliteToPostgres({
      source: webDbPath,
      target: 'postgresql://localhost/db',
      apply: false,
      dryRun: true,
    });
    assert.equal(dry.dryRun, true);
    assert.equal(dry.counts.users, 1);
    assert.equal(dry.counts.workspaces, 1);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
