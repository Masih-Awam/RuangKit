#!/usr/bin/env node
// Operator-only CLI to migrate legacy RuangKit Web backend SQLite databases to PostgreSQL.
// RuangKit Core SQLite databases are explicitly excluded and rejected.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { Pool } from 'pg';

const MAX_SUPPORTED_SQLITE_SCHEMA = 4;
const BATCH_SIZE = 200;

export function parseMigrateArgs(argv) {
  let source = '';
  let target = process.env.DATABASE_URL?.trim() || '';
  let secretKey = process.env.RUANGKIT_SECRET_KEY?.trim() || '';
  let apply = false;
  let dryRun = false;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--source' && argv[i + 1]) source = argv[++i];
    else if (arg === '--target' && argv[i + 1]) target = argv[++i];
    else if (arg === '--secret-key' && argv[i + 1]) secretKey = argv[++i];
    else if (arg === '--apply') apply = true;
    else if (arg === '--dry-run') dryRun = true;
    else throw new Error(`Unknown argument: ${arg}`);
  }
  if (!source) throw new Error('--source <sqlite-path> is required');
  if (!target) throw new Error('--target <postgres-url> or DATABASE_URL is required');
  if (apply && dryRun) throw new Error('--apply and --dry-run cannot be used together');
  if (!apply && !dryRun) dryRun = true;
  return { source, target, secretKey, apply, dryRun };
}

function parseSecretKey(rawKey) {
  if (!rawKey) return null;
  const buf = Buffer.from(rawKey, 'base64');
  if (buf.length !== 32) {
    throw new Error('Invalid RUANGKIT_SECRET_KEY: must be base64-encoded 32 bytes');
  }
  return buf;
}

function decryptRksec(value, keyBuf) {
  if (!value) return '';
  if (!value.startsWith('rksec:v1:')) return value;
  if (!keyBuf) {
    throw new Error('Encrypted rksec:v1 secret found but RUANGKIT_SECRET_KEY / --secret-key is missing');
  }
  const parts = value.split(':');
  if (parts.length !== 5) throw new Error('Malformed rksec:v1 ciphertext');
  const nonce = Buffer.from(parts[2], 'base64url');
  const tag = Buffer.from(parts[3], 'base64url');
  const body = Buffer.from(parts[4], 'base64url');
  const decipher = crypto.createDecipheriv('aes-256-gcm', keyBuf, nonce);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(body), decipher.final()]).toString('utf8');
}

function encryptRksec(plaintext, keyBuf) {
  if (!plaintext) return '';
  if (!keyBuf) {
    throw new Error('Legacy plaintext secret requires RUANGKIT_SECRET_KEY / --secret-key to encrypt for PostgreSQL');
  }
  const nonce = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', keyBuf, nonce);
  const enc = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `rksec:v1:${nonce.toString('base64url')}:${tag.toString('base64url')}:${enc.toString('base64url')}`;
}

function normalizeAndVerifySecret(raw, keyBuf) {
  if (!raw) return '';
  if (raw.startsWith('rksec:v1:')) {
    decryptRksec(raw, keyBuf);
    return raw;
  }
  return encryptRksec(raw, keyBuf);
}

function derivePublicJwk(privateJwkJson, kid) {
  const parsed = JSON.parse(privateJwkJson);
  if (parsed.kty !== 'EC' || parsed.crv !== 'P-256' || !parsed.x || !parsed.y || !parsed.d) {
    throw new Error(`Invalid EC P-256 private JWK for kid ${kid}`);
  }
  crypto.createPrivateKey({ key: parsed, format: 'jwk' });
  return { kty: 'EC', crv: 'P-256', x: parsed.x, y: parsed.y, kid, use: 'sig', alg: 'ES256' };
}

function assertSafeRegularSqliteFile(filePath) {
  const resolved = path.resolve(filePath);
  if (!fs.existsSync(resolved)) throw new Error(`Source SQLite file not found: ${filePath}`);
  const st = fs.lstatSync(resolved);
  if (st.isSymbolicLink() || !st.isFile()) {
    throw new Error(`Source SQLite path must be a regular file (not symlink): ${filePath}`);
  }
  return resolved;
}

function sanitizeWorkspaceJson(rawJson, userId) {
  const parsed = JSON.parse(rawJson);
  if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.homes) || !Array.isArray(parsed.rooms) || !Array.isArray(parsed.devices)) {
    throw new Error(`Corrupt workspace JSON for user ${userId}: missing required arrays`);
  }
  return JSON.stringify(parsed);
}

function normalizeTransportMode(raw) {
  if (!raw || raw === 'local' || raw === 'http') return 'http';
  if (raw === 'cloud' || raw === 'cloud-mqtt') return 'cloud-mqtt';
  if (raw === 'hybrid') return 'hybrid';
  throw new Error(`Unsupported core transport_mode: ${raw}`);
}

export async function migrateSqliteToPostgres(opts) {
  const resolvedSource = assertSafeRegularSqliteFile(opts.source);
  const keyBuf = parseSecretKey(opts.secretKey || process.env.RUANGKIT_SECRET_KEY?.trim() || '');
  const sqlite = new DatabaseSync(resolvedSource, { readOnly: true });
  let inReadTxn = false;

  try {
    sqlite.exec('BEGIN');
    inReadTxn = true;
    const integrity = sqlite.prepare('PRAGMA integrity_check').get();
    if (integrity?.integrity_check !== 'ok') {
      throw new Error(`SQLite integrity_check failed: ${integrity?.integrity_check ?? 'unknown'}`);
    }
    const versionRow = sqlite.prepare('PRAGMA user_version').get();
    const userVersion = Number(versionRow?.user_version ?? 0);
    if (userVersion > MAX_SUPPORTED_SQLITE_SCHEMA) {
      throw new Error(`Unsupported newer SQLite schema version ${userVersion} (max ${MAX_SUPPORTED_SQLITE_SCHEMA})`);
    }

    const tables = sqlite.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map((r) => r.name);
    if (tables.includes('zigbee_devices') || tables.includes('command_journal')) {
      throw new Error('Refusing to migrate RuangKit Core SQLite database (Core remains SQLite)');
    }
    if (!tables.includes('users') || !tables.includes('workspaces')) {
      throw new Error('Source SQLite database does not appear to be a RuangKit Web backend database');
    }

    const countTable = (t) => (tables.includes(t) ? Number(sqlite.prepare(`SELECT COUNT(*) AS c FROM ${t}`).get()?.c ?? 0) : 0);

    // Validate all rows (JSON, secrets, JWKS, FKs, emails, roles, transport) in bounded batches for both dry-run and apply
    const userIds = new Set();
    const seenEmails = new Set();
    for (const u of sqlite.prepare('SELECT id, email, role FROM users').iterate()) {
      if (!u.id || !u.email) throw new Error('Invalid user row with missing id or email');
      const normEmail = String(u.email).trim().toLowerCase();
      if (seenEmails.has(normEmail)) throw new Error(`Duplicate normalized email in source: ${normEmail}`);
      seenEmails.add(normEmail);
      if (u.role !== 'Administrator' && u.role !== 'Member') {
        throw new Error(`Unsupported user role "${u.role}" for user ${u.id}`);
      }
      userIds.add(u.id);
    }
    for (const w of sqlite.prepare('SELECT user_id, state_json FROM workspaces').iterate()) {
      if (!userIds.has(w.user_id)) throw new Error(`Orphan workspace user_id: ${w.user_id}`);
      sanitizeWorkspaceJson(w.state_json, w.user_id);
    }
    if (tables.includes('core_nodes')) {
      for (const c of sqlite.prepare('SELECT id, owner_id, token, transport_mode FROM core_nodes').iterate()) {
        if (c.owner_id && !userIds.has(c.owner_id)) throw new Error(`Orphan core_nodes owner_id: ${c.owner_id}`);
        normalizeTransportMode(c.transport_mode);
        normalizeAndVerifySecret(c.token ?? '', keyBuf);
      }
    }
    if (tables.includes('cloud_mqtt_config')) {
      for (const m of sqlite.prepare('SELECT owner_id, username, password FROM cloud_mqtt_config').iterate()) {
        if (m.owner_id && !userIds.has(m.owner_id)) throw new Error(`Orphan cloud_mqtt_config owner_id: ${m.owner_id}`);
        normalizeAndVerifySecret(m.username ?? '', keyBuf);
        normalizeAndVerifySecret(m.password ?? '', keyBuf);
      }
    }
    if (tables.includes('jwks_keys')) {
      const cols = sqlite.prepare('PRAGMA table_info(jwks_keys)').all().map((r) => r.name);
      const privCol = cols.includes('private_jwk') ? 'private_jwk' : 'private_jwk_json';
      for (const k of sqlite.prepare(`SELECT kid, ${privCol} AS priv FROM jwks_keys`).iterate()) {
        const plainJwk = decryptRksec(k.priv, keyBuf);
        derivePublicJwk(plainJwk, k.kid);
        normalizeAndVerifySecret(k.priv, keyBuf);
      }
    }

    const summary = {
      dryRun: !opts.apply,
      sourceSchemaVersion: userVersion,
      counts: {
        users: countTable('users'),
        workspaces: countTable('workspaces'),
        coreNodes: countTable('core_nodes'),
        cloudMqttConfig: countTable('cloud_mqtt_config'),
        jwksKeys: countTable('jwks_keys'),
      },
      excluded: {
        sessions: { count: countTable('sessions'), reason: 'invalidated_at_cutover' },
        refreshTokens: { count: countTable('refresh_tokens'), reason: 'invalidated_at_cutover' },
        legacyEnergyRows: { count: countTable('energy_history'), reason: 'legacy_unverified_energy_excluded' },
        coreLogs: { count: countTable('core_logs'), reason: 'ephemeral_operational_logs_excluded' },
        traceErrors: { count: countTable('trace_errors'), reason: 'ephemeral_trace_logs_excluded' },
        activityHistory: { count: countTable('activity_history'), reason: 'legacy_activity_excluded' },
        dashboardHistorySources: { count: countTable('dashboard_history_sources'), reason: 'explicit_dashboard_save_required' },
      },
    };

    if (!opts.apply) return summary;

    const pool = new Pool({ connectionString: opts.target });
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query('SELECT pg_advisory_xact_lock(728391045)');

      const targetTables = [
        'users',
        'sessions',
        'refresh_tokens',
        'workspaces',
        'core_nodes',
        'cloud_mqtt_config',
        'core_logs',
        'trace_errors',
        'jwks_keys',
        'dashboard_history_sources',
        'dashboard_history_revisions',
        'activity_history',
        'energy_history',
        'sensor_history_hourly',
      ];
      for (const tbl of targetTables) {
        const res = await client.query(`SELECT COUNT(*)::int AS c FROM ${tbl}`);
        if ((res.rows[0]?.c ?? 0) > 0) {
          throw new Error(`Target PostgreSQL table "${tbl}" is not empty (${res.rows[0].c} rows). Refusing to overwrite.`);
        }
      }

      const userCols = sqlite.prepare('PRAGMA table_info(users)').all().map((r) => r.name);
      const hasUserCreated = userCols.includes('created_at');
      let batch = [];
      for (const u of sqlite.prepare(`SELECT id, name, email, password_hash, role${hasUserCreated ? ', created_at' : ''} FROM users`).iterate()) {
        batch.push(u);
        if (batch.length >= BATCH_SIZE) {
          for (const row of batch) {
            await client.query(
              'INSERT INTO users (id, name, email, password_hash, role, created_at) VALUES ($1, $2, $3, $4, $5, $6)',
              [row.id, row.name, String(row.email).trim().toLowerCase(), row.password_hash, row.role, row.created_at || new Date().toISOString()]
            );
          }
          batch = [];
        }
      }
      for (const row of batch) {
        await client.query(
          'INSERT INTO users (id, name, email, password_hash, role, created_at) VALUES ($1, $2, $3, $4, $5, $6)',
          [row.id, row.name, String(row.email).trim().toLowerCase(), row.password_hash, row.role, row.created_at || new Date().toISOString()]
        );
      }

      for (const w of sqlite.prepare('SELECT user_id, state_json, updated_at FROM workspaces').iterate()) {
        const cleanJson = sanitizeWorkspaceJson(w.state_json, w.user_id);
        await client.query(
          'INSERT INTO workspaces (user_id, state_json, updated_at) VALUES ($1, $2::jsonb, $3)',
          [w.user_id, cleanJson, w.updated_at || new Date().toISOString()]
        );
      }

      if (tables.includes('core_nodes')) {
        for (const c of sqlite.prepare('SELECT id, owner_id, name, url, token, core_key, transport_mode, created_at, updated_at FROM core_nodes').iterate()) {
          const encToken = normalizeAndVerifySecret(c.token ?? '', keyBuf);
          await client.query(
            `INSERT INTO core_nodes (id, owner_id, name, url, token, core_key, transport_mode, created_at, updated_at)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
            [
              c.id,
              c.owner_id ? c.owner_id : null,
              c.name,
              c.url,
              encToken,
              c.core_key ?? '',
              normalizeTransportMode(c.transport_mode),
              c.created_at || new Date().toISOString(),
              c.updated_at || new Date().toISOString(),
            ]
          );
        }
      }

      if (tables.includes('cloud_mqtt_config')) {
        for (const m of sqlite.prepare('SELECT owner_id, broker_url, username, password, client_group, use_shared_sub, updated_at FROM cloud_mqtt_config LIMIT 1').iterate()) {
          await client.query(
            `INSERT INTO cloud_mqtt_config (id, owner_id, broker_url, username, password, client_group, use_shared_sub, updated_at)
             VALUES (1, $1, $2, $3, $4, $5, $6, $7)`,
            [
              m.owner_id ? m.owner_id : null,
              m.broker_url,
              normalizeAndVerifySecret(m.username ?? '', keyBuf),
              normalizeAndVerifySecret(m.password ?? '', keyBuf),
              m.client_group ?? '',
              Boolean(m.use_shared_sub),
              m.updated_at || new Date().toISOString(),
            ]
          );
        }
      }

      if (tables.includes('jwks_keys')) {
        const cols = sqlite.prepare('PRAGMA table_info(jwks_keys)').all().map((r) => r.name);
        const privCol = cols.includes('private_jwk') ? 'private_jwk' : 'private_jwk_json';
        const hasActive = cols.includes('is_active');
        const rows = sqlite.prepare(`SELECT kid, ${privCol} AS priv, created_at${hasActive ? ', is_active' : ''} FROM jwks_keys ORDER BY created_at DESC`).all();
        for (let idx = 0; idx < rows.length; idx++) {
          const k = rows[idx];
          const plainJwk = decryptRksec(k.priv, keyBuf);
          const pubJwk = derivePublicJwk(plainJwk, k.kid);
          const encPriv = normalizeAndVerifySecret(k.priv, keyBuf);
          const isActive = hasActive ? Boolean(k.is_active) : idx === 0;
          const createdAtMs = typeof k.created_at === 'number' ? k.created_at : (Date.parse(k.created_at) || Date.now());
          await client.query(
            `INSERT INTO jwks_keys (kid, alg, public_jwk, private_jwk, created_at, is_active)
             VALUES ($1, 'ES256', $2::jsonb, $3, $4, $5)`,
            [k.kid, JSON.stringify(pubJwk), encPriv, createdAtMs, isActive]
          );
        }
      }

      // Verify inserted counts inside transaction before commit
      const pgUsers = Number((await client.query('SELECT COUNT(*)::int AS c FROM users')).rows[0]?.c ?? 0);
      const pgWorkspaces = Number((await client.query('SELECT COUNT(*)::int AS c FROM workspaces')).rows[0]?.c ?? 0);
      const pgCores = Number((await client.query('SELECT COUNT(*)::int AS c FROM core_nodes')).rows[0]?.c ?? 0);
      const pgMqtt = Number((await client.query('SELECT COUNT(*)::int AS c FROM cloud_mqtt_config')).rows[0]?.c ?? 0);
      const pgJwks = Number((await client.query('SELECT COUNT(*)::int AS c FROM jwks_keys')).rows[0]?.c ?? 0);
      if (
        pgUsers !== summary.counts.users ||
        pgWorkspaces !== summary.counts.workspaces ||
        pgCores !== summary.counts.coreNodes ||
        pgMqtt !== Math.min(1, summary.counts.cloudMqttConfig) ||
        pgJwks !== summary.counts.jwksKeys
      ) {
        throw new Error('Post-migration count verification failed inside transaction');
      }

      await client.query('COMMIT');
      return summary;
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      throw err;
    } finally {
      client.release();
      await pool.end();
    }
  } finally {
    if (inReadTxn) {
      try { sqlite.exec('ROLLBACK'); } catch { /* ignore */ }
    }
    sqlite.close();
  }
}

const isMain = process.argv[1] && import.meta.url.endsWith(process.argv[1].replace(/\\/g, '/'));
if (isMain) {
  try {
    const opts = parseMigrateArgs(process.argv.slice(2));
    const result = await migrateSqliteToPostgres(opts);
    console.log(JSON.stringify(result, null, 2));
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err));
    process.exit(1);
  }
}
