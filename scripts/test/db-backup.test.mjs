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
  db.exec('PRAGMA journal_mode = WAL; PRAGMA user_version = 2;');
  db.exec('CREATE TABLE sessions (token_hash TEXT PRIMARY KEY); INSERT INTO sessions VALUES (\'tok1\');');
  db.exec('CREATE TABLE refresh_tokens (token_hash TEXT PRIMARY KEY); INSERT INTO refresh_tokens VALUES (\'ref1\');');
  db.exec('CREATE TABLE notes (id INTEGER PRIMARY KEY, body TEXT); INSERT INTO notes VALUES (1, \'uncheckpointed\');');
  // Keep db open (WAL active) while backing up.
  const { backupFile, manifestFile, manifest } = backupDatabase(dbPath, backupDir);
  db.close();

  assert.equal(manifest.schemaVersion, 2);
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
  db.exec('PRAGMA user_version = 2; CREATE TABLE t (id INTEGER PRIMARY KEY);');
  db.close();

  const { backupFile, manifestFile } = backupDatabase(dbPath, backupDir);
  const manifest = JSON.parse(fs.readFileSync(manifestFile, 'utf8'));
  manifest.sha256 = '0'.repeat(64);
  fs.writeFileSync(manifestFile, JSON.stringify(manifest));

  assert.throws(() => restoreDatabase(backupFile, dbPath, { confirm: true }), /checksum mismatch/);
});
