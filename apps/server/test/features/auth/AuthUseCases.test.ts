import crypto from 'node:crypto';
import { describe, it, expect, vi } from 'vitest';
import { openSqliteDatabase } from '../../../src/infrastructure/SqliteDatabase.ts';
import {
  SqliteSessionRepository,
  SqliteUserRepository,
} from '../../../src/infrastructure/repositories.ts';
import { JwksService } from '../../../src/infrastructure/JwksService.ts';
import { AuthUseCases } from '../../../src/features/auth/AuthUseCases.ts';

describe('server/application/AuthUseCases', () => {
  it('performs dummy scrypt work for unknown login emails', async () => {
    const db = openSqliteDatabase(':memory:');
    const users = new SqliteUserRepository(db);
    const auth = new AuthUseCases(users, new SqliteSessionRepository(db), new JwksService());
    const scryptSpy = vi.spyOn(crypto, 'scrypt');
    const result = await auth.login({ email: 'missing@example.com', password: 'not-a-real-password' });
    expect(result.ok).toBe(false);
    expect(scryptSpy).toHaveBeenCalledTimes(1);
    scryptSpy.mockRestore();
    db.close();
  });

  it('seeds at most one Administrator through the explicit bootstrap path', async () => {
    const db = openSqliteDatabase(':memory:');
    const users = new SqliteUserRepository(db);
    const auth = new AuthUseCases(users, new SqliteSessionRepository(db), new JwksService());
    expect(await auth.bootstrapAdministrator({
      name: 'Initial Admin',
      email: 'admin@example.com',
      password: 'a-very-long-bootstrap-secret',
    })).toBe(true);
    expect(await (await users.findByEmail('admin@example.com'))?.role).toBe('Administrator');
    expect(await auth.bootstrapAdministrator({
      name: 'Second Admin',
      email: 'second@example.com',
      password: 'another-long-bootstrap-secret',
    })).toBe(false);
    const member = await auth.register({ name: 'Member', email: 'member@example.com', password: 'password1234' });
    expect(member.ok && member.user.role).toBe('Member');
    db.close();
  });

  it('issues short-lived access tokens and rotates hashed refresh tokens, revoking reuse', async () => {
    const db = openSqliteDatabase(':memory:');
    const userRepo = new SqliteUserRepository(db);
    const sessionRepo = new SqliteSessionRepository(db);
    const jwks = new JwksService();
    const auth = new AuthUseCases(userRepo, sessionRepo, jwks);
    const registered = await auth.register({ name: 'Refresh User', email: 'refresh@example.com', password: 'password1234' });
    if (!registered.ok) throw new Error('registration failed');
    const claims = jwks.verifyJwt(registered.token);
    expect(claims?.exp && claims.exp - claims.iat).toBe(15 * 60);
    expect(registered.refreshToken).toHaveLength(64);
    expect(db.prepare('SELECT token_hash FROM refresh_tokens').get()).toEqual({
      token_hash: crypto.createHash('sha256').update(registered.refreshToken).digest('hex'),
    });
    expect(JSON.stringify(db.prepare('SELECT token_hash FROM refresh_tokens').all())).not.toContain(registered.refreshToken);

    const rotated = await auth.refresh(registered.refreshToken);
    expect(rotated.ok).toBe(true);
    if (!rotated.ok) throw new Error('refresh failed');
    expect(rotated.refreshToken).not.toBe(registered.refreshToken);
    expect((await auth.authenticateBearer(rotated.token))?.id).toBe(registered.user.id);
    expect((await auth.refresh(registered.refreshToken))?.ok).toBe(false);
    expect((await auth.refresh(rotated.refreshToken))?.ok).toBe(false);
    expect(await auth.authenticateBearer(rotated.token)).toBeNull();
    db.close();
  });

  it('revokes only the logged-out refresh family during normal logout', async () => {
    const db = openSqliteDatabase(':memory:');
    const userRepo = new SqliteUserRepository(db);
    const auth = new AuthUseCases(userRepo, new SqliteSessionRepository(db), new JwksService());
    const first = await auth.register({ name: 'Logout User', email: 'logout@example.com', password: 'password1234' });
    if (!first.ok) throw new Error('registration failed');
    const second = await auth.login({ email: 'logout@example.com', password: 'password1234' });
    if (!second.ok) throw new Error('login failed');
    await auth.logoutRefresh(first.refreshToken);
    expect((await auth.refresh(first.refreshToken))?.ok).toBe(false);
    expect((await auth.authenticateBearer(second.token))?.id).toBe(second.user.id);
    expect((await auth.refresh(second.refreshToken))?.ok).toBe(true);
    db.close();
  });

  it('supports default JwksService, ES256 JWKS JWTs, registration, login, session checks, and logout', async () => {
    const db = openSqliteDatabase(':memory:');
    const userRepo = new SqliteUserRepository(db);
    const sessRepo = new SqliteSessionRepository(db);
    const defaultAuth = new AuthUseCases(userRepo, sessRepo);
    expect(defaultAuth.getJwks().keys[0].alg).toBe('ES256');

    const jwks = new JwksService();
    const otherJwks = new JwksService();
    const auth = new AuthUseCases(userRepo, sessRepo, jwks);

    const jwksDoc = auth.getJwks();
    expect(jwksDoc.keys).toHaveLength(1);
    expect('d' in (jwksDoc.keys[0] as unknown as Record<string, unknown>)).toBe(false);

    // Validation checks on register
    const rBad = await auth.register({ name: 'A', email: 'bad', password: '123' });
    expect(rBad.ok).toBe(false);
    if (!rBad.ok) {
      expect(rBad.status).toBe(422);
      expect(rBad.fieldErrors?.name).toBeTruthy();
      expect(rBad.fieldErrors?.email).toBeTruthy();
      expect(rBad.fieldErrors?.password).toBe('Password must be 8-128 characters.');
    }

    const rSeven = await auth.register({ name: 'Seven', email: 'seven@ruangkit.io', password: '1234567' });
    expect(rSeven.ok).toBe(false);
    const rEight = await auth.register({ name: 'Eight', email: 'eight@ruangkit.io', password: '12345678' });
    expect(rEight.ok).toBe(true);

    const rOk = await auth.register({
      name: 'Faris',
      email: 'Faris@RuangKit.io',
      password: 'secretPassword',
    });
    expect(rOk.ok).toBe(true);
    if (!rOk.ok) throw new Error('register failed');
    expect(rOk.tokenType).toBe('Bearer');
    expect(rOk.jwksUri).toBe('/.well-known/jwks.json');
    expect(rOk.user.role).toBe('Member');

    // Duplicate email conflict
    const rDup = await auth.register({
      name: 'Faris 2',
      email: 'faris@ruangkit.io',
      password: 'secretPassword',
    });
    expect(rDup.ok).toBe(false);
    if (!rDup.ok) expect(rDup.status).toBe(409);

    // Tampered & alg:none & foreign key rejection
    const parts = rOk.token.split('.');
    const tamperedPayload = Buffer.from(
      JSON.stringify({
        sub: rOk.user.id,
        email: 'attacker@evil.test',
        iss: 'ruangkit-cloud',
        aud: 'ruangkit-api',
        exp: 9999999999,
      })
    ).toString('base64url');
    expect(await auth.authenticateBearer(`${parts[0]}.${tamperedPayload}.${parts[2]}`)).toBeNull();
    const algNoneHeader = Buffer.from(JSON.stringify({ alg: 'none', typ: 'JWT' })).toString(
      'base64url'
    );
    expect(await auth.authenticateBearer(`${algNoneHeader}.${parts[1]}.`)).toBeNull();
    expect(otherJwks.verifyJwt(rOk.token)).toBeNull();

    // Login validation & failure cases
    expect((await auth.login({ email: 'bad', password: '' })).ok).toBe(false);
    expect((await auth.login({ email: 'missing@example.com', password: 'abc' })).ok).toBe(false);
    expect((await auth.login({ email: 'faris@ruangkit.io', password: 'wrong' })).ok).toBe(false);

    const lOk = await auth.login({ email: 'faris@ruangkit.io', password: 'secretPassword' });
    expect(lOk.ok).toBe(true);
    if (!lOk.ok) throw new Error('login failed');

    // Corrupt stored password hashes
    await userRepo.save({
      id: 'u-badhash',
      name: 'Bad',
      email: 'badhash@example.com',
      passwordHash: 'nosalt',
      role: 'Member',
    });
    expect((await auth.login({ email: 'badhash@example.com', password: 'pw' })).ok).toBe(false);
    await userRepo.save({
      id: 'u-badlen',
      name: 'Bad2',
      email: 'badlen@example.com',
      passwordHash: 'abcd:00',
      role: 'Member',
    });
    expect((await auth.login({ email: 'badlen@example.com', password: 'pw' })).ok).toBe(false);

    // authenticateBearer edge cases
    expect(await auth.authenticateBearer(undefined)).toBeNull();
    expect(await auth.authenticateBearer('bad.jwt.token')).toBeNull();
    expect((await auth.authenticateBearer(lOk.token))?.email).toBe('faris@ruangkit.io');

    // Session owned by another user
    await userRepo.save({
      id: 'other-user',
      name: 'Other',
      email: 'other@example.com',
      passwordHash: 'x:y',
      role: 'Member',
    });
    const claims = jwks.verifyJwt(lOk.token)!;
    const tokHash = crypto.createHash('sha256').update(claims.jti).digest('hex');
    db.prepare('UPDATE sessions SET user_id = ? WHERE token_hash = ?').run('other-user', tokHash);
    expect(await auth.authenticateBearer(lOk.token)).toBeNull();

    // Expired session deletion
    db.prepare('UPDATE sessions SET user_id = ?, expires_at = ? WHERE token_hash = ?').run(
      claims.sub,
      Date.now() - 1000,
      tokHash
    );
    expect(await auth.authenticateBearer(lOk.token)).toBeNull();

    // User deleted / missing in repo while session still exists
    const lOk2 = await auth.login({ email: 'faris@ruangkit.io', password: 'secretPassword' });
    if (!lOk2.ok) throw new Error('login 2 failed');
    const lOk3 = await auth.login({ email: 'faris@ruangkit.io', password: 'secretPassword' });
    if (!lOk3.ok) throw new Error('login 3 failed');

    vi.spyOn(userRepo, 'findById').mockResolvedValueOnce(undefined);
    expect(await auth.authenticateBearer(lOk2.token)).toBeNull();

    // Logout valid & invalid & empty
    await auth.logout(undefined);
    await auth.logout('bad.token');
    await auth.logout(lOk3.token);
    expect(await auth.authenticateBearer(lOk3.token)).toBeNull();
    db.close();
  }, 15000);
});
