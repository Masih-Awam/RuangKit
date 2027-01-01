import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it, expect, afterEach } from 'vitest';
import { openSqliteDatabase } from '../../src/infrastructure/SqliteDatabase.ts';

describe('server/infrastructure/SqliteDatabase', () => {
  const dirs: string[] = [];

  afterEach(() => {
    for (const d of dirs) {
      fs.rmSync(d, { recursive: true, force: true });
    }
    dirs.length = 0;
  });

  it('opens in-memory and file-backed SQLite databases with all required tables', async () => {
    const mem = openSqliteDatabase(':memory:');
    const tables = mem
      .prepare("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name")
      .all() as Array<{ name: string }>;
    const names = tables.map((t) => t.name);
    expect(names).toContain('users');
    expect(names).toContain('sessions');
    expect(names).toContain('workspaces');
    expect(names).toContain('jwks_keys');
    expect(names).toContain('trace_errors');
    expect(names).toContain('core_nodes');
    expect(names).toContain('core_logs');
    expect(names).toContain('cloud_mqtt_config');
    mem.close();

    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rk-sqlite-'));
    dirs.push(dir);
    const dbFile = path.join(dir, 'nested', 'app.db');
    const disk = openSqliteDatabase(dbFile);
    expect(fs.existsSync(dbFile)).toBe(true);
    disk.close();
  });

  it('persists local data across restarts in WAL mode with private file permissions', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rk-sqlite-persist-'));
    dirs.push(dir);
    const dbFile = path.join(dir, 'nested', 'app.db');
    const first = openSqliteDatabase(dbFile);
    const journalMode = (first.prepare('PRAGMA journal_mode').get() as { journal_mode: string }).journal_mode;
    expect(journalMode).toBe('wal');
    first
      .prepare("INSERT INTO users (id, name, email, password_hash, role, created_at) VALUES ('u1','Local User','local@test.io','hash','Member','2026')")
      .run();
    first
      .prepare("INSERT INTO workspaces (user_id, state_json, updated_at) VALUES ('u1','{\"rooms\":[]}','2026')")
      .run();
    if (process.platform !== 'win32') {
      for (const suffix of ['', '-wal', '-shm']) {
        const dbFileWithSuffix = `${dbFile}${suffix}`;
        expect(fs.existsSync(dbFileWithSuffix), dbFileWithSuffix).toBe(true);
        expect(fs.statSync(dbFileWithSuffix).mode & 0o777, dbFileWithSuffix).toBe(0o600);
      }
      expect(fs.statSync(path.dirname(dbFile)).mode & 0o777).toBe(0o700);
    }
    first.close();

    // A new process opening the same local file must recover persisted data
    // without any GCS database bucket or cloud credentials.
    const second = openSqliteDatabase(dbFile);
    const user = second.prepare("SELECT email FROM users WHERE id = 'u1'").get() as { email: string };
    const workspace = second.prepare("SELECT state_json FROM workspaces WHERE user_id = 'u1'").get() as { state_json: string };
    expect(user.email).toBe('local@test.io');
    expect(workspace.state_json).toBe('{"rooms":[]}');
    second.close();
  });

  it('rejects symlinked SQLite database paths', async () => {
    if (process.platform === 'win32') return;
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rk-sqlite-link-'));
    dirs.push(dir);
    const target = path.join(dir, 'target.db');
    const link = path.join(dir, 'link.db');
    fs.writeFileSync(target, '', { mode: 0o600 });
    fs.symlinkSync(target, link);
    expect(() => openSqliteDatabase(link)).toThrow(/regular file/);
  });
});
