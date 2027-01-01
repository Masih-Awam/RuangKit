#!/usr/bin/env node
/**
 * PostgreSQL + TimescaleDB native backup and staged restore CLI.
 * Uses pg_dump (-Fc) and pg_restore with official TimescaleDB
 * timescaledb_pre_restore() / timescaledb_post_restore() hooks.
 */
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { Pool } from 'pg';

function sha256File(filePath) {
  const hash = crypto.createHash('sha256');
  hash.update(fs.readFileSync(filePath));
  return hash.digest('hex');
}

function secureFile(filePath) {
  if (process.platform !== 'win32' && fs.existsSync(filePath)) {
    fs.chmodSync(filePath, 0o600);
  }
}

export async function backupPostgres({ databaseUrl, outDir, container }) {
  if (!databaseUrl) throw new Error('databaseUrl is required');
  fs.mkdirSync(outDir, { recursive: true, mode: 0o700 });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const dumpPath = path.join(outDir, `ruangkit-pg-${stamp}.dump`);
  const manifestPath = `${dumpPath}.manifest.json`;

  const pool = new Pool({ connectionString: databaseUrl });
  let schemaVersion = 0;
  let timescaledbVersion = 'unknown';
  try {
    const mig = await pool.query('SELECT COALESCE(MAX(version), 0)::int AS v FROM schema_migrations');
    schemaVersion = mig.rows[0]?.v ?? 0;
    const ext = await pool.query("SELECT extversion FROM pg_extension WHERE extname = 'timescaledb'");
    timescaledbVersion = ext.rows[0]?.extversion ?? 'unknown';
  } finally {
    await pool.end();
  }

  const prevUmask = process.platform !== 'win32' ? process.umask(0o077) : undefined;
  try {
    const args = container
      ? ['exec', container, 'pg_dump', '-Fc', '--no-owner', '--no-acl', databaseUrl]
      : ['pg_dump', '-Fc', '--no-owner', '--no-acl', '-f', dumpPath, databaseUrl];
    const cmd = container ? 'docker' : args.shift();
    const res = container
      ? spawnSync(cmd, args, { encoding: null })
      : spawnSync(cmd, args, { stdio: 'inherit' });
    if (res.status !== 0) {
      throw new Error(`pg_dump failed with exit code ${res.status}`);
    }
    if (container) {
      fs.writeFileSync(dumpPath, res.stdout, { mode: 0o600 });
    }
    secureFile(dumpPath);
  } finally {
    if (prevUmask !== undefined) process.umask(prevUmask);
  }

  const manifest = {
    component: 'backend-postgres',
    schemaVersion,
    timescaledbVersion,
    utcTimestamp: new Date().toISOString(),
    sha256: sha256File(dumpPath),
    format: 'pg_dump_custom',
  };
  fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n', { mode: 0o600 });
  secureFile(manifestPath);
  return { dumpPath, manifestPath, manifest };
}

export async function restorePostgresToStaged({ dumpPath, stagedDatabaseUrl, container }) {
  const manifestPath = `${dumpPath}.manifest.json`;
  if (!fs.existsSync(dumpPath) || !fs.existsSync(manifestPath)) {
    throw new Error('Backup dump or manifest file missing');
  }
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  if (manifest.component !== 'backend-postgres') {
    throw new Error(`Component mismatch: expected backend-postgres, got ${manifest.component}`);
  }
  const actualHash = sha256File(dumpPath);
  if (actualHash !== manifest.sha256) {
    throw new Error('Backup checksum mismatch: archive may be tampered or corrupted');
  }

  const pool = new Pool({ connectionString: stagedDatabaseUrl });
  try {
    await pool.query('CREATE EXTENSION IF NOT EXISTS timescaledb');
    await pool.query('SELECT timescaledb_pre_restore()');
  } finally {
    await pool.end();
  }

  const res = container
    ? spawnSync('docker', ['exec', '-i', container, 'pg_restore', '--no-owner', '--no-acl', '-d', stagedDatabaseUrl], {
        input: fs.readFileSync(dumpPath),
        stdio: ['pipe', 'inherit', 'inherit'],
      })
    : spawnSync('pg_restore', ['--no-owner', '--no-acl', '-d', stagedDatabaseUrl, dumpPath], {
        stdio: 'inherit',
      });

  const postPool = new Pool({ connectionString: stagedDatabaseUrl });
  try {
    await postPool.query('SELECT timescaledb_post_restore()');
    if (res.status !== 0) {
      throw new Error(`pg_restore failed with exit code ${res.status}`);
    }
    await postPool.query('TRUNCATE TABLE sessions, refresh_tokens');
    const usersCount = Number((await postPool.query('SELECT COUNT(*)::int AS c FROM users')).rows[0]?.c ?? 0);
    return { ok: true, usersCount, schemaVersion: manifest.schemaVersion };
  } finally {
    await postPool.end();
  }
}

const isMain = process.argv[1] && import.meta.url.endsWith(process.argv[1].replace(/\\/g, '/'));
if (isMain) {
  const [cmd, ...rest] = process.argv.slice(2);
  const getArg = (flag) => {
    const idx = rest.indexOf(flag);
    return idx >= 0 ? rest[idx + 1] : undefined;
  };
  try {
    if (cmd === 'backup') {
      const result = await backupPostgres({
        databaseUrl: getArg('--database-url') || process.env.DATABASE_URL?.trim(),
        outDir: getArg('--out-dir') || 'backups/postgres',
        container: getArg('--container'),
      });
      console.log(JSON.stringify(result.manifest, null, 2));
    } else if (cmd === 'restore') {
      const result = await restorePostgresToStaged({
        dumpPath: getArg('--dump'),
        stagedDatabaseUrl: getArg('--staged-url'),
        container: getArg('--container'),
      });
      console.log(JSON.stringify(result, null, 2));
    } else {
      console.error('Usage: node scripts/pg-backup.mjs <backup|restore> ...');
      process.exit(1);
    }
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err));
    process.exit(1);
  }
}
