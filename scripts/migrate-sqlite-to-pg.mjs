#!/usr/bin/env node
// Operator-only CLI to migrate legacy RuangKit Web backend SQLite databases to PostgreSQL.
// RuangKit Core SQLite databases are explicitly excluded and rejected.
import fs from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { Pool } from 'pg';

export function parseMigrateArgs(argv) {
  let source = '';
  let target = process.env.DATABASE_URL?.trim() || '';
  let apply = false;
  let dryRun = false;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--source' && argv[i + 1]) {
      source = argv[++i];
    } else if (arg === '--target' && argv[i + 1]) {
      target = argv[++i];
    } else if (arg === '--apply') {
      apply = true;
    } else if (arg === '--dry-run') {
      dryRun = true;
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }
  if (!source) throw new Error('--source <sqlite-path> is required');
  if (!target) throw new Error('--target <postgres-url> or DATABASE_URL is required');
  if (!apply && !dryRun) {
    dryRun = true;
  }
  return { source, target, apply, dryRun };
}

export async function migrateSqliteToPostgres(opts) {
  if (!fs.existsSync(opts.source)) {
    throw new Error(`Source SQLite file not found: ${opts.source}`);
  }

  const sqlite = new DatabaseSync(opts.source, { readOnly: true });
  try {
    const tables = sqlite
      .prepare("SELECT name FROM sqlite_master WHERE type='table'")
      .all()
      .map((r) => r.name);

    if (tables.includes('zigbee_devices') || tables.includes('command_journal')) {
      throw new Error('Refusing to migrate RuangKit Core SQLite database (Core remains SQLite)');
    }
    if (!tables.includes('users') || !tables.includes('workspaces')) {
      throw new Error('Source SQLite database does not appear to be a RuangKit Web backend database');
    }

    const users = sqlite.prepare('SELECT id, name, email, password_hash, role FROM users').all();
    const workspaces = sqlite.prepare('SELECT user_id, state_json, updated_at FROM workspaces').all();
    const cores = tables.includes('core_nodes')
      ? sqlite.prepare('SELECT id, owner_id, name, url, token, core_key, transport_mode, created_at, updated_at FROM core_nodes').all()
      : [];
    const mqtt = tables.includes('cloud_mqtt_config')
      ? sqlite.prepare('SELECT id, owner_id, broker_url, username, password, client_group, use_shared_sub, updated_at FROM cloud_mqtt_config').all()
      : [];
    const jwks = tables.includes('jwks_keys')
      ? sqlite.prepare('SELECT kid, private_jwk_json, created_at FROM jwks_keys').all()
      : [];

    const summary = {
      dryRun: !opts.apply,
      counts: {
        users: users.length,
        workspaces: workspaces.length,
        coreNodes: cores.length,
        cloudMqttConfig: mqtt.length,
        jwksKeys: jwks.length,
      },
      excluded: {
        sessions: 'invalidated_at_cutover',
        refreshTokens: 'invalidated_at_cutover',
      },
    };

    if (!opts.apply) {
      return summary;
    }

    const pool = new Pool({ connectionString: opts.target });
    const client = await pool.connect();
    try {
      const existingUsers = await client.query('SELECT COUNT(*)::int AS c FROM users');
      if ((existingUsers.rows[0]?.c ?? 0) > 0) {
        throw new Error('Target PostgreSQL database is not empty (users table has rows). Refusing to overwrite.');
      }

      await client.query('BEGIN');
      for (const u of users) {
        await client.query(
          'INSERT INTO users (id, name, email, password_hash, role) VALUES ($1, $2, $3, $4, $5)',
          [u.id, u.name, String(u.email).trim().toLowerCase(), u.password_hash, u.role]
        );
      }
      for (const w of workspaces) {
        const parsed = JSON.parse(w.state_json);
        await client.query(
          'INSERT INTO workspaces (user_id, state_json, updated_at) VALUES ($1, $2::jsonb, $3)',
          [w.user_id, JSON.stringify(parsed), w.updated_at || new Date().toISOString()]
        );
      }
      for (const c of cores) {
        await client.query(
          `INSERT INTO core_nodes (id, owner_id, name, url, token, core_key, transport_mode, created_at, updated_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
          [
            c.id,
            c.owner_id ?? null,
            c.name,
            c.url,
            c.token ?? '',
            c.core_key ?? '',
            c.transport_mode ?? 'local',
            c.created_at || new Date().toISOString(),
            c.updated_at || new Date().toISOString(),
          ]
        );
      }
      for (const m of mqtt) {
        await client.query(
          `INSERT INTO cloud_mqtt_config (id, owner_id, broker_url, username, password, client_group, use_shared_sub, updated_at)
           VALUES (1, $1, $2, $3, $4, $5, $6, $7)`,
          [
            m.owner_id ?? null,
            m.broker_url,
            m.username ?? '',
            m.password ?? '',
            m.client_group ?? '',
            Boolean(m.use_shared_sub),
            m.updated_at || new Date().toISOString(),
          ]
        );
      }
      for (const k of jwks) {
        await client.query(
          `INSERT INTO jwks_keys (kid, alg, public_jwk, private_jwk, created_at, is_active)
           VALUES ($1, 'ES256', '{}'::jsonb, $2, $3, TRUE)`,
          [k.kid, k.private_jwk_json, Date.parse(k.created_at) || Date.now()]
        );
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
