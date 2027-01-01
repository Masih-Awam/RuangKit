#!/usr/bin/env node
/**
 * PostgreSQL + TimescaleDB native backup and staged restore CLI.
 * Uses pg_dump (-Fc) and pg_restore --exit-on-error with official TimescaleDB
 * timescaledb_pre_restore() / timescaledb_post_restore() hooks and streaming I/O.
 */
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { Pool } from 'pg';

const COMMAND_TIMEOUT_MS = 120_000;

async function sha256FileStream(filePath) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    const stream = fs.createReadStream(filePath);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('end', () => resolve(hash.digest('hex')));
    stream.on('error', reject);
  });
}

function secureFile(filePath) {
  if (process.platform !== 'win32' && fs.existsSync(filePath)) {
    fs.chmodSync(filePath, 0o600);
  }
}

function normalizeDbTarget(rawUrl) {
  const parsed = new URL(rawUrl);
  const port = parsed.port || '5432';
  return `${parsed.hostname.toLowerCase()}:${port}${parsed.pathname}`;
}

function toContainerDbUrl(rawUrl, container) {
  const parsed = new URL(rawUrl);
  const host = parsed.hostname.toLowerCase();
  if (host !== '127.0.0.1' && host !== 'localhost' && host !== '::1' && host !== '[::1]') {
    throw new Error(`--container only supports local loopback database URLs, got host "${parsed.hostname}"`);
  }
  const expectedPort = parsed.port || '5432';
  const portCheck = spawnSync('docker', ['port', container, '5432/tcp'], {
    encoding: 'utf8',
    timeout: COMMAND_TIMEOUT_MS,
  });
  if (portCheck.status !== 0) {
    throw new Error(`Unable to verify container "${container}" port mapping: ${(portCheck.stderr || '').trim()}`);
  }
  const mappings = String(portCheck.stdout || '')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  const matchesPort = mappings.some((line) => line.endsWith(`:${expectedPort}`));
  if (!matchesPort) {
    throw new Error(
      `Container "${container}" does not publish port 5432/tcp on host port ${expectedPort} (got: ${mappings.join(', ') || 'none'})`
    );
  }
  parsed.hostname = '127.0.0.1';
  parsed.port = '5432';
  return parsed.toString();
}

function decryptRksecSample(ciphertext, secretKeyBase64) {
  if (!secretKeyBase64) {
    throw new Error('Encrypted rksec:v1 secrets present in restored DB but RUANGKIT_SECRET_KEY is missing');
  }
  const keyBuf = Buffer.from(secretKeyBase64, 'base64');
  if (keyBuf.length !== 32) {
    throw new Error('Invalid RUANGKIT_SECRET_KEY: must be base64-encoded 32 bytes');
  }
  const parts = ciphertext.split(':');
  if (parts.length !== 5) throw new Error('Malformed rksec:v1 ciphertext in restored DB');
  const decipher = crypto.createDecipheriv('aes-256-gcm', keyBuf, Buffer.from(parts[2], 'base64url'));
  decipher.setAuthTag(Buffer.from(parts[3], 'base64url'));
  Buffer.concat([decipher.update(Buffer.from(parts[4], 'base64url')), decipher.final()]);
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
    if (container) {
      const fd = fs.openSync(dumpPath, 'w', 0o600);
      try {
        const res = spawnSync('docker', ['exec', container, 'pg_dump', '-Fc', '--no-owner', '--no-acl', toContainerDbUrl(databaseUrl, container)], {
          stdio: ['ignore', fd, 'pipe'],
          timeout: COMMAND_TIMEOUT_MS,
        });
        if (res.status !== 0) {
          throw new Error(`pg_dump failed with exit code ${res.status}`);
        }
      } finally {
        fs.closeSync(fd);
      }
    } else {
      const res = spawnSync('pg_dump', ['-Fc', '--no-owner', '--no-acl', '-f', dumpPath, databaseUrl], {
        stdio: ['ignore', 'ignore', 'pipe'],
        timeout: COMMAND_TIMEOUT_MS,
      });
      if (res.status !== 0) {
        throw new Error(`pg_dump failed with exit code ${res.status}`);
      }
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
    sha256: await sha256FileStream(dumpPath),
    format: 'pg_dump_custom',
  };
  fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n', { mode: 0o600 });
  secureFile(manifestPath);
  return { dumpPath, manifestPath, manifest };
}

export async function restorePostgresToStaged({
  dumpPath,
  stagedDatabaseUrl,
  liveDatabaseUrl,
  secretKey = process.env.RUANGKIT_SECRET_KEY?.trim() || '',
  container,
}) {
  if (!stagedDatabaseUrl) throw new Error('stagedDatabaseUrl is required');
  if (liveDatabaseUrl && normalizeDbTarget(stagedDatabaseUrl) === normalizeDbTarget(liveDatabaseUrl)) {
    throw new Error('Refusing restore: staged database URL matches live database URL');
  }

  const manifestPath = `${dumpPath}.manifest.json`;
  if (!fs.existsSync(dumpPath) || !fs.existsSync(manifestPath)) {
    throw new Error('Backup dump or manifest file missing');
  }
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  if (manifest.component !== 'backend-postgres') {
    throw new Error(`Component mismatch: expected backend-postgres, got ${manifest.component}`);
  }
  const actualHash = await sha256FileStream(dumpPath);
  if (actualHash !== manifest.sha256) {
    throw new Error('Backup checksum mismatch: archive may be tampered or corrupted');
  }

  // Guard: staged DB must be empty before running CREATE EXTENSION / pre_restore
  const prePool = new Pool({ connectionString: stagedDatabaseUrl });
  try {
    const existingTables = await prePool.query(
      "SELECT tablename FROM pg_tables WHERE schemaname = 'public'"
    );
    if (existingTables.rows.length > 0) {
      throw new Error('Staged database is not empty; provide a fresh disposable staged database.');
    }
    await prePool.query('CREATE EXTENSION IF NOT EXISTS timescaledb');
    await prePool.query('SELECT timescaledb_pre_restore()');
  } finally {
    await prePool.end();
  }

  let restoreStatus = 1;
  if (container) {
    const fd = fs.openSync(dumpPath, 'r');
    try {
      const res = spawnSync(
        'docker',
        ['exec', '-i', container, 'pg_restore', '--exit-on-error', '--no-owner', '--no-acl', '-d', toContainerDbUrl(stagedDatabaseUrl, container)],
        { stdio: [fd, 'ignore', 'pipe'], timeout: COMMAND_TIMEOUT_MS }
      );
      restoreStatus = res.status ?? 1;
    } finally {
      fs.closeSync(fd);
    }
  } else {
    const res = spawnSync(
      'pg_restore',
      ['--exit-on-error', '--no-owner', '--no-acl', '-d', stagedDatabaseUrl, dumpPath],
      { stdio: ['ignore', 'ignore', 'pipe'], timeout: COMMAND_TIMEOUT_MS }
    );
    restoreStatus = res.status ?? 1;
  }

  const postPool = new Pool({ connectionString: stagedDatabaseUrl });
  try {
    await postPool.query('SELECT timescaledb_post_restore()');
    if (restoreStatus !== 0) {
      throw new Error(`pg_restore failed with exit code ${restoreStatus}; staged database left quarantined`);
    }

    const ext = await postPool.query("SELECT extversion FROM pg_extension WHERE extname = 'timescaledb'");
    if (!ext.rows[0]) {
      throw new Error('Restored database is missing timescaledb extension');
    }
    if (manifest.timescaledbVersion && manifest.timescaledbVersion !== 'unknown' && ext.rows[0].extversion !== manifest.timescaledbVersion) {
      throw new Error(`Restored timescaledb version ${ext.rows[0].extversion} does not match manifest ${manifest.timescaledbVersion}`);
    }
    const mig = await postPool.query('SELECT COALESCE(MAX(version), 0)::int AS v FROM schema_migrations');
    const restoredSchemaVersion = mig.rows[0]?.v ?? 0;
    if (restoredSchemaVersion !== manifest.schemaVersion) {
      throw new Error(`Restored schema version ${restoredSchemaVersion} does not match manifest ${manifest.schemaVersion}`);
    }

    // Verify encrypted secrets (core_nodes, cloud_mqtt_config, jwks_keys) can be decrypted with matching RUANGKIT_SECRET_KEY
    const encCore = await postPool.query("SELECT token FROM core_nodes WHERE token LIKE 'rksec:v1:%' LIMIT 1");
    if (encCore.rows[0]?.token) {
      decryptRksecSample(encCore.rows[0].token, secretKey);
    }
    const encMqtt = await postPool.query(
      "SELECT username, password FROM cloud_mqtt_config WHERE username LIKE 'rksec:v1:%' OR password LIKE 'rksec:v1:%' LIMIT 1"
    );
    if (encMqtt.rows[0]) {
      if (encMqtt.rows[0].username?.startsWith('rksec:v1:')) decryptRksecSample(encMqtt.rows[0].username, secretKey);
      if (encMqtt.rows[0].password?.startsWith('rksec:v1:')) decryptRksecSample(encMqtt.rows[0].password, secretKey);
    }
    const encJwks = await postPool.query("SELECT private_jwk FROM jwks_keys WHERE private_jwk LIKE 'rksec:v1:%' LIMIT 1");
    if (encJwks.rows[0]?.private_jwk) {
      decryptRksecSample(encJwks.rows[0].private_jwk, secretKey);
    }

    await postPool.query('TRUNCATE TABLE sessions, refresh_tokens');
    const usersCount = Number((await postPool.query('SELECT COUNT(*)::int AS c FROM users')).rows[0]?.c ?? 0);
    const workspacesCount = Number((await postPool.query('SELECT COUNT(*)::int AS c FROM workspaces')).rows[0]?.c ?? 0);
    return { ok: true, usersCount, workspacesCount, schemaVersion: restoredSchemaVersion };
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
        liveDatabaseUrl: getArg('--live-url') || process.env.DATABASE_URL?.trim(),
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
