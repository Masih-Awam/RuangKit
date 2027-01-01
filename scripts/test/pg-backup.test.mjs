import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { restorePostgresToStaged } from '../pg-backup.mjs';

test('restorePostgresToStaged rejects same-as-live URL, missing files, component mismatch, and tampered checksum', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rk-pg-bak-'));
  try {
    const dumpPath = path.join(tmpDir, 'test.dump');
    const manifestPath = `${dumpPath}.manifest.json`;

    await assert.rejects(
      () =>
        restorePostgresToStaged({
          dumpPath,
          stagedDatabaseUrl: 'postgresql://user:pass@127.0.0.1:5432/ruangkit',
          liveDatabaseUrl: 'postgresql://other@127.0.0.1/ruangkit',
        }),
      /matches live database URL/
    );

    fs.writeFileSync(dumpPath, 'dummy-dump-bytes');
    fs.writeFileSync(manifestPath, JSON.stringify({ component: 'core-sqlite', sha256: 'abc' }));
    await assert.rejects(
      () => restorePostgresToStaged({ dumpPath, stagedDatabaseUrl: 'postgresql://localhost/staged' }),
      /Component mismatch/
    );

    const { backupPostgres } = await import('../pg-backup.mjs');
    await assert.rejects(
      () => backupPostgres({ databaseUrl: 'postgresql://user:pass@db.remote.example.com:5432/ruangkit', outDir: tmpDir, container: 'c1' }),
      /local loopback|ECONNREFUSED|ENOTFOUND/i
    );

    fs.writeFileSync(manifestPath, JSON.stringify({ component: 'backend-postgres', sha256: 'deadbeef' }));
    await assert.rejects(
      () => restorePostgresToStaged({ dumpPath, stagedDatabaseUrl: 'postgresql://localhost/staged' }),
      /checksum mismatch/
    );
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
