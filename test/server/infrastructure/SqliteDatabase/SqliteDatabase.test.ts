import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it, expect, afterEach } from 'vitest';
import { openSqliteDatabase } from '../../../../server/infrastructure/SqliteDatabase.ts';

describe('server/infrastructure/SqliteDatabase', () => {
  const dirs: string[] = [];

  afterEach(() => {
    for (const d of dirs) {
      fs.rmSync(d, { recursive: true, force: true });
    }
    dirs.length = 0;
  });

  it('opens in-memory and file-backed SQLite databases with all required tables', () => {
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
});
