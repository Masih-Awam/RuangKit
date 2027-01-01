#!/usr/bin/env node
/**
 * Local SQLite backup and offline recovery CLI (Backend & Core).
 * Uses SQLite VACUUM INTO for WAL-consistent snapshots, writes a SHA-256 manifest
 * (never containing secrets), and performs offline-only restore with full
 * target+WAL rollback safety, key validation, and session/baseline reset.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const COMPONENT_LIMITS = {
  backend: { maxSchemaVersion: 3, requiredTables: ['users', 'workspaces', 'core_nodes'] },
  core: { maxSchemaVersion: 4, requiredTables: ['devices', 'zigbee_devices', 'command_journal'] },
};

function assertRegularFile(filePath) {
  const stat = fs.lstatSync(filePath);
  if (stat.isSymbolicLink() || !stat.isFile()) {
    throw new Error(`Path must be a regular file (symlinks rejected): ${filePath}`);
  }
}

function assertSafeSidecars(dbPath) {
  for (const suffix of ['-wal', '-shm']) {
    const sidecar = `${dbPath}${suffix}`;
    if (fs.existsSync(sidecar)) assertRegularFile(sidecar);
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

function detectComponent(db, explicitComponent) {
  if (explicitComponent && COMPONENT_LIMITS[explicitComponent]) return explicitComponent;
  const tables = new Set(
    db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map((r) => r.name)
  );
  if (tables.has('users') && tables.has('workspaces')) return 'backend';
  if (tables.has('devices') || tables.has('command_journal')) return 'core';
  return 'backend';
}

function verifySqlite(dbPath, explicitComponent) {
  const db = new DatabaseSync(dbPath, { readOnly: true });
  try {
    const integrity = db.prepare('PRAGMA integrity_check;').get();
    if (integrity?.integrity_check !== 'ok') {
      throw new Error(`SQLite integrity_check failed: ${JSON.stringify(integrity)}`);
    }
    const component = detectComponent(db, explicitComponent);
    const spec = COMPONENT_LIMITS[component];
    const versionRow = db.prepare('PRAGMA user_version;').get();
    const schemaVersion = Number(versionRow?.user_version ?? 0);
    if (schemaVersion > spec.maxSchemaVersion) {
      throw new Error(
        `Unsupported newer ${component} schema version ${schemaVersion} (supported <= ${spec.maxSchemaVersion}).`
      );
    }
    const tables = new Set(
      db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map((r) => r.name)
    );
    for (const reqTable of spec.requiredTables) {
      if (!tables.has(reqTable)) {
        throw new Error(`Database missing required ${component} table: ${reqTable}`);
      }
    }
    return { component, schemaVersion };
  } finally {
    db.close();
  }
}

function validateSecretKeyIfNeeded(dbPath, secretKeyBase64) {
  const db = new DatabaseSync(dbPath, { readOnly: true });
  try {
    const tables = new Set(
      db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map((r) => r.name)
    );
    let encryptedValue = null;
    if (tables.has('core_nodes')) {
      const row = db.prepare("SELECT token FROM core_nodes WHERE token LIKE 'rksec:v1:%' LIMIT 1").get();
      if (row) encryptedValue = row.token;
    }
    if (!encryptedValue && tables.has('cloud_mqtt_config')) {
      const row = db.prepare("SELECT password FROM cloud_mqtt_config WHERE password LIKE 'rksec:v1:%' LIMIT 1").get();
      if (row) encryptedValue = row.password;
    }
    if (!encryptedValue && tables.has('jwks_keys')) {
      const row = db.prepare("SELECT private_jwk_json FROM jwks_keys WHERE private_jwk_json LIKE 'rksec:v1:%' LIMIT 1").get();
      if (row) encryptedValue = row.private_jwk_json;
    }
    if (!encryptedValue) return;
    if (!secretKeyBase64) {
      throw new Error('Backup contains encrypted secrets (rksec:v1); RUANGKIT_SECRET_KEY is required.');
    }
    const key = Buffer.from(secretKeyBase64, 'base64');
    if (key.length !== 32) {
      throw new Error('RUANGKIT_SECRET_KEY must be a base64-encoded 32-byte key.');
    }
    const parts = encryptedValue.split(':');
    if (parts.length !== 5 || parts[0] !== 'rksec' || parts[1] !== 'v1') {
      throw new Error('Invalid rksec:v1 encrypted secret format.');
    }
    const iv = Buffer.from(parts[2], 'base64url');
    const tag = Buffer.from(parts[3], 'base64url');
    const ciphertext = Buffer.from(parts[4], 'base64url');
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAuthTag(tag);
    decipher.update(ciphertext);
    decipher.final();
  } catch (error) {
    throw new Error(`Encryption key validation failed: ${error instanceof Error ? error.message : String(error)}`);
  } finally {
    db.close();
  }
}

export function backupDatabase(sourceDbPath, outDir, options = {}) {
  assertRegularFile(sourceDbPath);
  assertSafeSidecars(sourceDbPath);
  fs.mkdirSync(outDir, { recursive: true, mode: 0o700 });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const baseName = path.basename(sourceDbPath, path.extname(sourceDbPath));
  const backupFile = path.join(outDir, `${baseName}-${stamp}.db`);
  const manifestFile = path.join(outDir, `${baseName}-${stamp}.manifest.json`);

  if (fs.existsSync(backupFile) || fs.existsSync(manifestFile)) {
    throw new Error(`Backup output collision: ${backupFile}`);
  }

  const db = new DatabaseSync(sourceDbPath);
  try {
    const escaped = backupFile.replace(/'/g, "''");
    db.exec(`VACUUM INTO '${escaped}';`);
  } finally {
    db.close();
  }

  secureFile(backupFile);
  const { component, schemaVersion } = verifySqlite(backupFile, options.component);
  const stat = fs.statSync(backupFile);
  const sha256 = sha256File(backupFile);
  const manifest = {
    component,
    schemaVersion,
    createdAt: new Date().toISOString(),
    file: path.basename(backupFile),
    sizeBytes: stat.size,
    sha256,
  };
  fs.writeFileSync(manifestFile, JSON.stringify(manifest, null, 2), { mode: 0o600, flag: 'wx' });
  return { backupFile, manifestFile, manifest };
}

export function restoreDatabase(backupDbPath, targetDbPath, options = {}) {
  if (!options.confirm) {
    throw new Error('Offline restore requires --confirm after stopping all services using the target DB.');
  }
  const resolvedBackup = path.resolve(backupDbPath);
  const resolvedTarget = path.resolve(targetDbPath);
  if (resolvedBackup === resolvedTarget) {
    throw new Error('Backup source and restore target must not be the same file.');
  }

  assertRegularFile(resolvedBackup);
  assertSafeSidecars(resolvedTarget);

  const manifestPath = resolvedBackup.replace(/\.db$/, '.manifest.json');
  if (!fs.existsSync(manifestPath)) {
    throw new Error(`Backup manifest is required for managed restore: ${manifestPath}`);
  }
  assertRegularFile(manifestPath);
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  if (!manifest.sha256 || !manifest.component || typeof manifest.schemaVersion !== 'number' || typeof manifest.sizeBytes !== 'number') {
    throw new Error('Backup manifest is missing required fields.');
  }
  const stat = fs.statSync(resolvedBackup);
  if (stat.size !== manifest.sizeBytes) {
    throw new Error(`Backup size mismatch: expected ${manifest.sizeBytes}, got ${stat.size}`);
  }
  const actualHash = sha256File(resolvedBackup);
  if (manifest.sha256 !== actualHash) {
    throw new Error(`Backup checksum mismatch: expected ${manifest.sha256}, got ${actualHash}`);
  }
  const expectedComponent = options.component ?? manifest.component;
  if (manifest.component !== expectedComponent) {
    throw new Error(`Backup component mismatch: manifest is ${manifest.component}, expected ${expectedComponent}`);
  }

  const { component, schemaVersion } = verifySqlite(resolvedBackup, expectedComponent);
  if (schemaVersion !== manifest.schemaVersion) {
    throw new Error(`Backup schemaVersion mismatch: manifest=${manifest.schemaVersion}, db=${schemaVersion}`);
  }
  if (fs.existsSync(resolvedTarget)) {
    const targetInfo = verifySqlite(resolvedTarget, component);
    if (targetInfo.component !== component) {
      throw new Error(`Cross-component restore refused: target is ${targetInfo.component}, backup is ${component}`);
    }
  }
  if (component === 'backend') {
    validateSecretKeyIfNeeded(resolvedBackup, options.secretKey ?? process.env.RUANGKIT_SECRET_KEY);
  }

  const targetDir = path.dirname(resolvedTarget);
  fs.mkdirSync(targetDir, { recursive: true, mode: 0o700 });
  const stamp = `${Date.now()}-${process.pid}`;
  const stagedPath = path.join(targetDir, `.restore-stage-${stamp}.db`);
  const rollbackPath = `${resolvedTarget}.rollback-${stamp}`;

  let rollbackCreated = false;
  try {
    fs.copyFileSync(resolvedBackup, stagedPath, fs.constants.COPYFILE_EXCL);
    secureFile(stagedPath);

    if (component === 'backend') {
      const stagedDb = new DatabaseSync(stagedPath);
      try {
        stagedDb.exec('DELETE FROM sessions;');
        stagedDb.exec('DELETE FROM refresh_tokens;');
        // Reset automation observation baselines so restored state never replays stale crossings.
        const wsRows = stagedDb.prepare('SELECT user_id, state_json FROM workspaces').all();
        const updateWs = stagedDb.prepare('UPDATE workspaces SET state_json = ? WHERE user_id = ?');
        for (const row of wsRows) {
          try {
            const parsed = JSON.parse(row.state_json);
            if (parsed && Array.isArray(parsed.automations)) {
              parsed.automations = parsed.automations.map((rule) => ({ ...rule, conditionMet: undefined }));
              updateWs.run(JSON.stringify(parsed), row.user_id);
            }
          } catch {
            // Preserve unreadable row as-is for explicit recovery.
          }
        }
      } finally {
        stagedDb.close();
      }
    }

    if (fs.existsSync(resolvedTarget)) {
      assertRegularFile(resolvedTarget);
      // Create a WAL-consistent rollback snapshot of the current target before replacing it.
      const currentDb = new DatabaseSync(resolvedTarget);
      try {
        const escapedRollback = rollbackPath.replace(/'/g, "''");
        currentDb.exec(`VACUUM INTO '${escapedRollback}';`);
      } finally {
        currentDb.close();
      }
      secureFile(rollbackPath);
      rollbackCreated = true;
    }

    if (options.injectReplaceFailure) {
      throw new Error('Injected replacement failure');
    }

    for (const suffix of ['-wal', '-shm']) {
      const sidecar = `${resolvedTarget}${suffix}`;
      if (fs.existsSync(sidecar)) fs.unlinkSync(sidecar);
    }
    fs.renameSync(stagedPath, resolvedTarget);
    secureFile(resolvedTarget);
  } catch (error) {
    if (fs.existsSync(stagedPath)) fs.unlinkSync(stagedPath);
    if (rollbackCreated && fs.existsSync(rollbackPath)) {
      for (const suffix of ['-wal', '-shm']) {
        const sidecar = `${resolvedTarget}${suffix}`;
        if (fs.existsSync(sidecar)) fs.unlinkSync(sidecar);
      }
      fs.copyFileSync(rollbackPath, resolvedTarget);
      secureFile(resolvedTarget);
    }
    throw error;
  }

  return { targetDbPath: resolvedTarget, rollbackPath: rollbackCreated ? rollbackPath : undefined, component };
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
