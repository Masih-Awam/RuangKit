import { describe, expect, it } from 'vitest';
import { AuthUseCases } from '../../../src/features/auth/AuthUseCases.ts';
import { openSqliteDatabase } from '../../../src/infrastructure/SqliteDatabase.ts';
import { SqliteSessionRepository, SqliteUserRepository } from '../../../src/infrastructure/repositories.ts';
import { JwksService } from '../../../src/infrastructure/JwksService.ts';

describe('server/features/auth/AuthUseCases.security', () => {
  it('returns controlled 409 conflict on concurrent normalized email registration', async () => {
    const db = openSqliteDatabase(':memory:');
    const userRepo = new SqliteUserRepository(db);
    const sessionRepo = new SqliteSessionRepository(db);
    const auth = new AuthUseCases(userRepo, sessionRepo, await JwksService.create());

    // Simulate race where findByEmail returns undefined for both before save() throws unique constraint
    const originalFindByEmail = userRepo.findByEmail.bind(userRepo);
    let callCount = 0;
    userRepo.findByEmail = async (email: string) => {
      callCount += 1;
      if (callCount <= 2) return undefined;
      return originalFindByEmail(email);
    };

    const [r1, r2] = await Promise.all([
      auth.register({ name: 'Alice One', email: 'Race@Example.com', password: 'password123' }),
      auth.register({ name: 'Alice Two', email: ' race@example.com ', password: 'password123' }),
    ]);

    const outcomes = [r1, r2];
    expect(outcomes.filter((o) => o.ok)).toHaveLength(1);
    const conflict = outcomes.find((o) => !o.ok);
    expect(conflict).toMatchObject({ ok: false, status: 409, slug: 'email-conflict' });
    db.close();
  });

  it('rejects public registration when allowPublicRegistration is false', async () => {
    const db = openSqliteDatabase(':memory:');
    const auth = new AuthUseCases(
      new SqliteUserRepository(db),
      new SqliteSessionRepository(db),
      await JwksService.create(),
      { allowPublicRegistration: false }
    );

    const res = await auth.register({ name: 'Blocked', email: 'blocked@example.com', password: 'password123' });
    expect(res).toMatchObject({ ok: false, status: 403, slug: 'registration-disabled' });
    db.close();
  });

  it('revokes only the replayed refresh family access sessions and preserves unrelated families', async () => {
    const db = openSqliteDatabase(':memory:');
    const userRepo = new SqliteUserRepository(db);
    const sessionRepo = new SqliteSessionRepository(db);
    const auth = new AuthUseCases(userRepo, sessionRepo, await JwksService.create());

    const reg = await auth.register({ name: 'User', email: 'user@example.com', password: 'password123' });
    expect(reg.ok).toBe(true);
    if (!reg.ok) return;

    const secondLogin = await auth.login({ email: 'user@example.com', password: 'password123' });
    expect(secondLogin.ok).toBe(true);
    if (!secondLogin.ok) return;

    // Rotate family 1 once
    const rotated1 = await auth.refresh(reg.refreshToken);
    expect(rotated1.ok).toBe(true);
    if (!rotated1.ok) return;

    // Replay old refresh token from family 1 -> must revoke family 1 access + refresh, keep family 2 alive
    const replayed = await auth.refresh(reg.refreshToken);
    expect(replayed.ok).toBe(false);

    expect(await auth.authenticateBearer(rotated1.token)).toBeNull();
    expect(await auth.authenticateBearer(secondLogin.token)).not.toBeNull();
    const family2Refresh = await auth.refresh(secondLogin.refreshToken);
    expect(family2Refresh.ok).toBe(true);
    db.close();
  });

  it('fails closed when session repository throws on DB outage', async () => {
    const db = openSqliteDatabase(':memory:');
    const userRepo = new SqliteUserRepository(db);
    const sessionRepo = new SqliteSessionRepository(db);
    const auth = new AuthUseCases(userRepo, sessionRepo, await JwksService.create());

    const reg = await auth.register({ name: 'User', email: 'outage@example.com', password: 'password123' });
    expect(reg.ok).toBe(true);
    if (!reg.ok) return;

    sessionRepo.findByTokenHash = async () => {
      throw new Error('ECONNREFUSED');
    };
    await expect(auth.authenticateBearer(reg.token)).rejects.toThrow('ECONNREFUSED');

    sessionRepo.revokeRefreshToken = async () => {
      throw new Error('ECONNREFUSED');
    };
    await expect(auth.logoutRefresh(reg.refreshToken)).rejects.toThrow('ECONNREFUSED');
    db.close();
  });

  it('rejects JWTs with wrong signature or claims', async () => {
    const jwksA = await JwksService.create();
    const jwksB = await JwksService.create();
    const signedByB = jwksB.signJwt({
      sub: 'usr-1',
      name: 'User',
      email: 'u@example.com',
      role: 'Member',
      jti: 'jti-1',
      ttlSeconds: 300,
    });
    expect(jwksA.verifyJwt(signedByB)).toBeNull();
  });
});
