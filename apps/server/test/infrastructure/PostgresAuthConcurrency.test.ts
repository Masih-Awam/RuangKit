import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PostgresDatabase } from '../../src/infrastructure/PostgresDatabase.ts';
import { resolvePostgresConfig } from '../../src/infrastructure/PostgresConfig.ts';
import { ALL_MIGRATIONS } from '../../src/infrastructure/migrations/index.ts';
import {
  PostgresSessionRepository,
  PostgresUserRepository,
  SessionFamilyRevokedError,
} from '../../src/infrastructure/PostgresRepositories.ts';
import { AuthUseCases } from '../../src/features/auth/AuthUseCases.ts';
import { JwksService } from '../../src/infrastructure/JwksService.ts';

const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL?.trim();

describe.skipIf(!TEST_DATABASE_URL)('PostgresAuthConcurrency (real PostgreSQL)', () => {
  let db: PostgresDatabase;
  const schemaName = `test_auth_pg_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  let users: PostgresUserRepository;
  let sessions: PostgresSessionRepository;
  let auth: AuthUseCases;

  beforeAll(async () => {
    const setupDb = new PostgresDatabase(resolvePostgresConfig({ DATABASE_URL: TEST_DATABASE_URL }));
    await setupDb.query(`CREATE SCHEMA ${schemaName}`);
    await setupDb.close();

    const config = resolvePostgresConfig({ DATABASE_URL: TEST_DATABASE_URL });
    db = new PostgresDatabase({ ...config, searchPath: schemaName });
    // Run migrations 1..4 first to test v4 -> v5 legacy session invalidation
    await db.runMigrations(ALL_MIGRATIONS.slice(0, 4));

    users = new PostgresUserRepository(db);
    sessions = new PostgresSessionRepository(db);
    auth = new AuthUseCases(users, sessions, await JwksService.create());
  });

  afterAll(async () => {
    if (db) await db.close();
    const cleanupDb = new PostgresDatabase(resolvePostgresConfig({ DATABASE_URL: TEST_DATABASE_URL }));
    await cleanupDb.query(`DROP SCHEMA IF EXISTS ${schemaName} CASCADE`);
    await cleanupDb.close();
  });

  it('invalidates legacy v4 detached sessions (family_id IS NULL) on migration 005 upgrade', async () => {
    await users.save({
      id: 'usr-legacy',
      name: 'Legacy User',
      email: 'legacy@example.com',
      passwordHash: 'salt:hash',
      role: 'Member',
    });
    const now = Date.now();
    await db.query(
      'INSERT INTO sessions (token_hash, user_id, created_at, expires_at) VALUES ($1, $2, $3, $4)',
      ['legacy-hash-1', 'usr-legacy', now, now + 600_000]
    );

    await db.runMigrations(ALL_MIGRATIONS);
    expect(await sessions.findByTokenHash('legacy-hash-1')).toBeUndefined();
  });

  it('serializes concurrent refresh/replay/logout on the family lock without deadlock and preserves unrelated families', async () => {
    const reg = await auth.register({ name: 'PG User', email: 'pguser@example.com', password: 'password123' });
    expect(reg.ok).toBe(true);
    if (!reg.ok) return;

    const otherLogin = await auth.login({ email: 'pguser@example.com', password: 'password123' });
    expect(otherLogin.ok).toBe(true);
    if (!otherLogin.ok) return;

    // Concurrent refresh attempts with the same refresh token: at most 1 succeeds, replay revokes family 1
    const [r1, r2, r3] = await Promise.all([
      auth.refresh(reg.refreshToken),
      auth.refresh(reg.refreshToken),
      auth.refresh(reg.refreshToken),
    ]);
    const succeeded = [r1, r2, r3].filter((r) => r.ok);
    expect(succeeded.length).toBeLessThanOrEqual(1);

    // Trigger explicit replay of reg.refreshToken -> family 1 access & refresh must both be dead
    const replay = await auth.refresh(reg.refreshToken);
    expect(replay.ok).toBe(false);
    expect(await auth.authenticateBearer(reg.token)).toBeNull();
    if (succeeded[0]?.ok) {
      expect(await auth.authenticateBearer(succeeded[0].token)).toBeNull();
    }

    // Unrelated family 2 remains valid
    expect(await auth.authenticateBearer(otherLogin.token)).not.toBeNull();
    const otherRotated = await auth.refresh(otherLogin.refreshToken);
    expect(otherRotated.ok).toBe(true);
  });

  it('rejects session INSERT when refresh family is revoked and handles concurrent bootstrap/email conflict', async () => {
    await sessions.saveRefreshToken('rt-revoked-1', 'usr-legacy', 'fam-revoked-1', Date.now(), Date.now() + 60_000);
    await sessions.revokeRefreshFamily('fam-revoked-1');
    await expect(
      sessions.save({
        tokenHash: 'sess-dead-1',
        userId: 'usr-legacy',
        familyId: 'fam-revoked-1',
        createdAt: Date.now(),
        expiresAt: Date.now() + 60_000,
      })
    ).rejects.toThrow(SessionFamilyRevokedError);

    const [b1, b2] = await Promise.all([
      auth.bootstrapAdministrator({ name: 'Admin 1', email: 'Admin@Example.com', password: 'password123' }),
      auth.bootstrapAdministrator({ name: 'Admin 2', email: ' admin@example.com ', password: 'password123' }),
    ]);
    expect([b1, b2].filter(Boolean)).toHaveLength(1);

    const [c1, c2] = await Promise.all([
      auth.register({ name: 'Dup 1', email: 'Dup@Example.com', password: 'password123' }),
      auth.register({ name: 'Dup 2', email: ' dup@example.com ', password: 'password123' }),
    ]);
    expect([c1, c2].filter((r) => r.ok)).toHaveLength(1);
    expect([c1, c2].find((r) => !r.ok)).toMatchObject({ ok: false, status: 409, slug: 'email-conflict' });
  });
});
