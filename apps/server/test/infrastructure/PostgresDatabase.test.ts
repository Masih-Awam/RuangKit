import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { PostgresDatabase, type SqlMigration } from '../../src/infrastructure/PostgresDatabase.ts';
import { redactDatabaseUrl, resolvePostgresConfig } from '../../src/infrastructure/PostgresConfig.ts';
import { ALL_MIGRATIONS } from '../../src/infrastructure/migrations/index.ts';

const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL?.trim();

describe('PostgresConfig', () => {
  it('fails clearly when DATABASE_URL is missing or invalid', async () => {
    expect(() => resolvePostgresConfig({})).toThrow(/DATABASE_URL is required/);
    expect(() => resolvePostgresConfig({ DATABASE_URL: 'not-a-url' })).toThrow(/Invalid DATABASE_URL/);
    expect(() => resolvePostgresConfig({ DATABASE_URL: 'sqlite://foo.db' })).toThrow(/postgres:\/\//);
  });

  it('redacts username and password in database URLs', async () => {
    const redacted = redactDatabaseUrl('postgresql://ruangkit:supersecret@localhost:5432/ruangkit');
    expect(redacted).not.toContain('supersecret');
    expect(redacted).not.toContain('ruangkit:supersecret');
    expect(redacted).toContain('***');
  });

  it('sanitizes secret tokens from idle pool error logs', async () => {
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const pgDb = new PostgresDatabase(
      resolvePostgresConfig({ DATABASE_URL: 'postgresql://ruangkit:pw@127.0.0.1:5432/ruangkit' })
    );
    try {
      const pool = (pgDb as unknown as { pool: { emit: (ev: string, err: Error) => void } }).pool;
      pool.emit('error', new Error('connection failed with Bearer tok_secret_12345 and password=mysecretpass'));
      expect(errSpy).toHaveBeenCalledTimes(1);
      const logged = String(errSpy.mock.calls[0]?.[1] ?? '');
      expect(logged).not.toContain('tok_secret_12345');
      expect(logged).not.toContain('mysecretpass');
      expect(logged).toContain('[REDACTED]');
    } finally {
      errSpy.mockRestore();
      await pgDb.close();
    }
  });
});

describe.skipIf(!TEST_DATABASE_URL)('PostgresDatabase (real PostgreSQL + TimescaleDB)', () => {
  let db: PostgresDatabase;
  const schemaName = `test_pg_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;

  beforeAll(async () => {
    const setupDb = new PostgresDatabase(resolvePostgresConfig({ DATABASE_URL: TEST_DATABASE_URL }));
    await setupDb.query(`CREATE SCHEMA ${schemaName}`);
    await setupDb.close();

    const config = resolvePostgresConfig({ DATABASE_URL: TEST_DATABASE_URL });
    db = new PostgresDatabase({ ...config, searchPath: schemaName });
  });

  afterAll(async () => {
    if (db) {
      await db.query(`DROP SCHEMA IF EXISTS ${schemaName} CASCADE`).catch(() => {});
      await db.close();
    }
  });

  it('runs migrations on fresh schema and is idempotent when run twice', async () => {
    await db.runMigrations(ALL_MIGRATIONS);
    await db.runMigrations(ALL_MIGRATIONS);

    const res = await db.query<{ version: number; name: string }>(
      'SELECT version, name FROM schema_migrations ORDER BY version ASC'
    );
    expect(res.rows.map((r) => r.version)).toEqual(ALL_MIGRATIONS.map((m) => m.version));
    expect(res.rows[0]?.name).toBe('initial_schema');
  });

  it('rolls back failed migration without recording version', async () => {
    const nextVersion = Math.max(...ALL_MIGRATIONS.map((m) => m.version)) + 1;
    const badMigration: SqlMigration = {
      version: nextVersion,
      name: 'bad_migration',
      sql: 'CREATE TABLE good_tmp (id INT); INVALID SQL SYNTAX HERE;',
    };
    await expect(db.runMigrations([...ALL_MIGRATIONS, badMigration])).rejects.toThrow(
      new RegExp(`Migration ${nextVersion}`)
    );

    const res = await db.query<{ version: number }>(
      'SELECT version FROM schema_migrations WHERE version = $1',
      [nextVersion]
    );
    expect(res.rows).toHaveLength(0);
  });

  it('refuses unknown newer schema version', async () => {
    await db.query('INSERT INTO schema_migrations (version, name) VALUES (999, $1)', ['future']);
    await expect(db.runMigrations(ALL_MIGRATIONS)).rejects.toThrow(/newer than supported/);
    await db.query('DELETE FROM schema_migrations WHERE version = 999');
  });

  it('handles parameterized SQL injection inputs safely', async () => {
    const maliciousId = "u-1'; DROP TABLE users; --";
    await db.query(
      'INSERT INTO users (id, name, email, password_hash, role) VALUES ($1, $2, $3, $4, $5)',
      [maliciousId, 'Attacker', 'attacker@example.com', 'hash', 'user']
    );
    const res = await db.query<{ id: string }>('SELECT id FROM users WHERE id = $1', [maliciousId]);
    expect(res.rows[0]?.id).toBe(maliciousId);
    await db.query('DELETE FROM users WHERE id = $1', [maliciousId]);
  });

  it('commits and rolls back concurrent transactions and releases clients', async () => {
    await expect(
      db.withTransaction(async (client) => {
        await client.query(
          'INSERT INTO users (id, name, email, password_hash, role) VALUES ($1, $2, $3, $4, $5)',
          ['u-tx-fail', 'Fail', 'fail@example.com', 'hash', 'user']
        );
        throw new Error('boom');
      })
    ).rejects.toThrow('boom');

    const afterFail = await db.query('SELECT id FROM users WHERE id = $1', ['u-tx-fail']);
    expect(afterFail.rows).toHaveLength(0);

    await Promise.all(
      Array.from({ length: 5 }, (_, idx) =>
        db.withTransaction(async (client) => {
          await client.query(
            'INSERT INTO users (id, name, email, password_hash, role) VALUES ($1, $2, $3, $4, $5)',
            [`u-tx-${idx}`, `User ${idx}`, `tx${idx}@example.com`, 'hash', 'user']
          );
        })
      )
    );
    const countRes = await db.query<{ count: string }>(
      "SELECT COUNT(*)::text AS count FROM users WHERE id LIKE 'u-tx-%'"
    );
    expect(countRes.rows[0]?.count).toBe('5');
    await db.query("DELETE FROM users WHERE id LIKE 'u-tx-%'");
  });

  it('reports healthCheck true when connected and false after close', async () => {
    expect(await db.healthCheck()).toBe(true);
    const tempDb = new PostgresDatabase(resolvePostgresConfig({ DATABASE_URL: TEST_DATABASE_URL }));
    expect(await tempDb.healthCheck()).toBe(true);
    await tempDb.close();
    expect(await tempDb.healthCheck()).toBe(false);
  });
});
