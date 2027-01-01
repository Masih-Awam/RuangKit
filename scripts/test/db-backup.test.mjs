import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, test } from 'node:test';
import { backupDatabase, restoreDatabase } from '../db-backup.mjs';

const tempDirs = [];

function makeTempDir() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rk-backup-test-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    fs.rmSync(tempDirs.pop(), { recursive: true, force: true });
  }
});

test('backupDatabase creates WAL-consistent snapshot with manifest and restoreDatabase invalidates sessions', () => {
  const dir = makeTempDir();
  const dbPath = path.join(dir, 'ruangkit.db');
  const backupDir = path.join(dir, 'backups');

  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA user_version = 4;');
  db.exec('CREATE TABLE users (id TEXT PRIMARY KEY); CREATE TABLE workspaces (user_id TEXT PRIMARY KEY, state_json TEXT); CREATE TABLE core_nodes (id TEXT PRIMARY KEY, token TEXT);');
  db.exec('CREATE TABLE sessions (token_hash TEXT PRIMARY KEY); INSERT INTO sessions VALUES (\'tok1\');');
  db.exec('CREATE TABLE refresh_tokens (token_hash TEXT PRIMARY KEY); INSERT INTO refresh_tokens VALUES (\'ref1\');');
  db.exec('CREATE TABLE notes (id INTEGER PRIMARY KEY, body TEXT); INSERT INTO notes VALUES (1, \'uncheckpointed\');');
  // Keep db open (WAL active) while backing up.
  const { backupFile, manifestFile, manifest } = backupDatabase(dbPath, backupDir);
  db.close();

  assert.equal(manifest.schemaVersion, 4);
  assert.ok(fs.existsSync(backupFile));
  assert.ok(fs.existsSync(manifestFile));

  // Mutate target DB, then restore and verify rollback copy + session invalidation.
  const targetDb = new DatabaseSync(dbPath);
  targetDb.exec('DELETE FROM notes;');
  targetDb.close();

  assert.throws(() => restoreDatabase(backupFile, dbPath, { confirm: false }), /--confirm/);

  const res = restoreDatabase(backupFile, dbPath, { confirm: true });
  assert.ok(res.rollbackPath && fs.existsSync(res.rollbackPath));

  const restored = new DatabaseSync(dbPath, { readOnly: true });
  const notes = restored.prepare('SELECT body FROM notes').all();
  const sessions = restored.prepare('SELECT token_hash FROM sessions').all();
  const refresh = restored.prepare('SELECT token_hash FROM refresh_tokens').all();
  restored.close();

  assert.equal(notes.length, 1);
  assert.equal(notes[0]?.body, 'uncheckpointed');
  assert.equal(sessions.length, 0);
  assert.equal(refresh.length, 0);
});

test('restoreDatabase refuses tampered backup checksum', () => {
  const dir = makeTempDir();
  const dbPath = path.join(dir, 'ruangkit.db');
  const backupDir = path.join(dir, 'backups');

  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA user_version = 4; CREATE TABLE users (id TEXT PRIMARY KEY); CREATE TABLE workspaces (user_id TEXT PRIMARY KEY, state_json TEXT); CREATE TABLE core_nodes (id TEXT PRIMARY KEY, token TEXT);');
  db.close();

  const { backupFile, manifestFile } = backupDatabase(dbPath, backupDir);
  const manifest = JSON.parse(fs.readFileSync(manifestFile, 'utf8'));
  manifest.sha256 = '0'.repeat(64);
  fs.writeFileSync(manifestFile, JSON.stringify(manifest));

  assert.throws(() => restoreDatabase(backupFile, dbPath, { confirm: true }), /checksum mismatch/);
});

test('restoreDatabase preserves complete WAL target on injected replacement failure and supports Core DB', () => {
  const dir = makeTempDir();
  const dbPath = path.join(dir, 'ruangkit.db');
  const backupDir = path.join(dir, 'backups');

  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA user_version = 4;');
  db.exec('CREATE TABLE users (id TEXT PRIMARY KEY); CREATE TABLE workspaces (user_id TEXT PRIMARY KEY, state_json TEXT); CREATE TABLE core_nodes (id TEXT PRIMARY KEY, token TEXT);');
  db.exec('CREATE TABLE sessions (token_hash TEXT PRIMARY KEY); CREATE TABLE refresh_tokens (token_hash TEXT PRIMARY KEY);');
  db.exec("INSERT INTO users VALUES ('u1');");
  const { backupFile } = backupDatabase(dbPath, backupDir);
  // Add an uncheckpointed WAL row to target before attempting restore with injected failure.
  db.exec("INSERT INTO users VALUES ('u-wal-only');");
  assert.throws(
    () => restoreDatabase(backupFile, dbPath, { confirm: true, injectReplaceFailure: true }),
    /Injected replacement failure/
  );
  db.close();

  const afterFail = new DatabaseSync(dbPath, { readOnly: true });
  const users = afterFail.prepare('SELECT id FROM users ORDER BY id').all();
  afterFail.close();
  assert.equal(users.length, 2);
  assert.equal(users[0]?.id, 'u-wal-only');

  // Core DB backup & restore (actual Core tables: devices, zigbee_devices, command_journal; schema version 4).
  const coreDbPath = path.join(dir, 'ruangkit-core.db');
  const coreDb = new DatabaseSync(coreDbPath);
  coreDb.exec('PRAGMA user_version = 4; CREATE TABLE devices (id TEXT PRIMARY KEY); CREATE TABLE zigbee_devices (ieee TEXT PRIMARY KEY); CREATE TABLE command_journal (id TEXT PRIMARY KEY);');
  coreDb.exec("INSERT INTO devices VALUES ('d1');");
  coreDb.close();
  const coreBackup = backupDatabase(coreDbPath, backupDir, { component: 'core' });
  assert.equal(coreBackup.manifest.component, 'core');
  assert.equal(coreBackup.manifest.schemaVersion, 4);
  const coreRestore = restoreDatabase(coreBackup.backupFile, coreDbPath, { confirm: true, component: 'core' });
  assert.equal(coreRestore.component, 'core');

  // Wrong RUANGKIT_SECRET_KEY must refuse restore BEFORE touching target DB.
  const encDbPath = path.join(dir, 'enc.db');
  const encDb = new DatabaseSync(encDbPath);
  encDb.exec('PRAGMA user_version = 4; CREATE TABLE users (id TEXT PRIMARY KEY); CREATE TABLE workspaces (user_id TEXT PRIMARY KEY, state_json TEXT); CREATE TABLE core_nodes (id TEXT PRIMARY KEY, token TEXT);');
  encDb.exec('CREATE TABLE sessions (token_hash TEXT PRIMARY KEY); CREATE TABLE refresh_tokens (token_hash TEXT PRIMARY KEY);');
  encDb.exec("INSERT INTO core_nodes VALUES ('c1', 'rksec:v1:AAAAAAAAAAAAAAAA:BBBBBBBBBBBBBBBBBBBBBB:CCCC');");
  encDb.close();
  const encBackup = backupDatabase(encDbPath, backupDir);
  assert.throws(
    () => restoreDatabase(encBackup.backupFile, encDbPath, { confirm: true, secretKey: Buffer.alloc(32, 7).toString('base64') }),
    /Encryption key validation failed/
  );
});
