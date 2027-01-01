#!/usr/bin/env node
/**
 * Local SQLite backup and offline recovery CLI.
 * Uses SQLite VACUUM INTO for WAL-consistent online/offline backups,
 * writes a SHA-256 manifest (never containing secrets), and performs
 * offline-only restore with rollback safety and session invalidation.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const MAX_SUPPORTED_SCHEMA_VERSION = 2;

function assertRegularFile(filePath) {
  const stat = fs.lstatSync(filePath);
  if (stat.isSymbolicLink() || !stat.isFile()) {
    throw new Error(`Path must be a regular file (symlinks rejected): ${filePath}`);
  }
}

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

function verifySqlite(dbPath) {
  const db = new DatabaseSync(dbPath, { readOnly: true });
  try {
    const integrity = db.prepare('PRAGMA integrity_check;').get();
    if (integrity?.integrity_check !== 'ok') {
      throw new Error(`SQLite integrity_check failed: ${JSON.stringify(integrity)}`);
    }
    const versionRow = db.prepare('PRAGMA user_version;').get();
    const schemaVersion = Number(versionRow?.user_version ?? 0);
    if (schemaVersion > MAX_SUPPORTED_SCHEMA_VERSION) {
      throw new Error(
        `Unsupported newer schema version ${schemaVersion} (supported <= ${MAX_SUPPORTED_SCHEMA_VERSION}).`
      );
    }
    return schemaVersion;
  } finally {
    db.close();
  }
}

export function backupDatabase(sourceDbPath, outDir) {
  assertRegularFile(sourceDbPath);
  fs.mkdirSync(outDir, { recursive: true, mode: 0o700 });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const baseName = path.basename(sourceDbPath, path.extname(sourceDbPath));
  const backupFile = path.join(outDir, `${baseName}-${stamp}.db`);
  const manifestFile = path.join(outDir, `${baseName}-${stamp}.manifest.json`);

  const db = new DatabaseSync(sourceDbPath);
  try {
    const escaped = backupFile.replace(/'/g, "''");
    db.exec(`VACUUM INTO '${escaped}';`);
  } finally {
    db.close();
  }

  secureFile(backupFile);
  const schemaVersion = verifySqlite(backupFile);
  const stat = fs.statSync(backupFile);
  const sha256 = sha256File(backupFile);
  const manifest = {
    component: baseName,
    schemaVersion,
    createdAt: new Date().toISOString(),
    file: path.basename(backupFile),
    sizeBytes: stat.size,
    sha256,
  };
  fs.writeFileSync(manifestFile, JSON.stringify(manifest, null, 2), { mode: 0o600 });
  return { backupFile, manifestFile, manifest };
}

export function restoreDatabase(backupDbPath, targetDbPath, options = {}) {
  if (!options.confirm) {
    throw new Error('Offline restore requires --confirm after stopping all services using the target DB.');
  }
  assertRegularFile(backupDbPath);
  const manifestPath = backupDbPath.replace(/\.db$/, '.manifest.json');
  if (fs.existsSync(manifestPath)) {
    assertRegularFile(manifestPath);
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    const actualHash = sha256File(backupDbPath);
    if (manifest.sha256 && manifest.sha256 !== actualHash) {
      throw new Error(`Backup checksum mismatch: expected ${manifest.sha256}, got ${actualHash}`);
    }
  }
  verifySqlite(backupDbPath);

  const targetDir = path.dirname(targetDbPath);
  fs.mkdirSync(targetDir, { recursive: true, mode: 0o700 });
  const stagedPath = path.join(targetDir, `.restore-stage-${Date.now()}.db`);
  const rollbackPath = `${targetDbPath}.rollback-${Date.now()}`;

  fs.copyFileSync(backupDbPath, stagedPath);
  secureFile(stagedPath);

  // Invalidate restored sessions/refresh tokens so stale auth cannot be resurrected.
  const stagedDb = new DatabaseSync(stagedPath);
  try {
    const hasSessions = stagedDb
      .prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='sessions'")
      .get();
    if (hasSessions) stagedDb.exec('DELETE FROM sessions;');
    const hasRefresh = stagedDb
      .prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='refresh_tokens'")
      .get();
    if (hasRefresh) stagedDb.exec('DELETE FROM refresh_tokens;');
  } finally {
    stagedDb.close();
  }

  let hadTarget = false;
  if (fs.existsSync(targetDbPath)) {
    assertRegularFile(targetDbPath);
    fs.copyFileSync(targetDbPath, rollbackPath);
    secureFile(rollbackPath);
    hadTarget = true;
  }

  try {
    for (const suffix of ['-wal', '-shm']) {
      const sidecar = `${targetDbPath}${suffix}`;
      if (fs.existsSync(sidecar)) fs.unlinkSync(sidecar);
    }
    fs.renameSync(stagedPath, targetDbPath);
    secureFile(targetDbPath);
  } catch (error) {
    if (fs.existsSync(stagedPath)) fs.unlinkSync(stagedPath);
    if (hadTarget && fs.existsSync(rollbackPath)) {
      fs.copyFileSync(rollbackPath, targetDbPath);
      secureFile(targetDbPath);
    }
    throw error;
  }

  return { targetDbPath, rollbackPath: hadTarget ? rollbackPath : undefined };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const [cmd, arg1, arg2, ...rest] = process.argv.slice(2);
  try {
    if (cmd === 'backup' && arg1 && arg2) {
      const res = backupDatabase(path.resolve(arg1), path.resolve(arg2));
      console.log(JSON.stringify(res.manifest));
    } else if (cmd === 'restore' && arg1 && arg2) {
      const confirm = rest.includes('--confirm');
      const res = restoreDatabase(path.resolve(arg1), path.resolve(arg2), { confirm });
      console.log(JSON.stringify(res));
    } else {
      console.error('Usage: node scripts/db-backup.mjs <backup <db> <outDir> | restore <backupDb> <targetDb> --confirm>');
      process.exit(2);
    }
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}
