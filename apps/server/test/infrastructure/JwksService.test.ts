import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { openSqliteDatabase } from '../../src/infrastructure/SqliteDatabase.ts';
import { JwksService } from '../../src/infrastructure/JwksService.ts';

describe('server/infrastructure/JwksService', () => {
  const dirs: string[] = [];

  afterEach(() => {
    vi.restoreAllMocks();
    for (const d of dirs) {
      fs.rmSync(d, { recursive: true, force: true });
    }
    dirs.length = 0;
  });

  it('persists ES256 signing key in SQLite across server restarts', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rk-jwks-'));
    dirs.push(tmpDir);
    const dbFile = path.join(tmpDir, 'jwks.db');

    const rows = new Map<string, { kid: string; alg: string; public_jwk: unknown; private_jwk: string; created_at: number; is_active: boolean }>();
    const pgDb = {
      query: async (sql: string, params: unknown[] = []) => {
        if (sql.includes('WHERE kid = $1')) {
          const found = rows.get(params[0] as string);
          return { rows: found ? [found] : [] };
        }
        if (sql.includes('FROM jwks_keys')) {
          return { rows: [...rows.values()] };
        }
        if (sql.includes('UPDATE jwks_keys')) {
          for (const row of rows.values()) row.is_active = false;
          return { rows: [] };
        }
        if (sql.includes('INSERT INTO jwks_keys')) {
          const [kid, alg, public_jwk, private_jwk, created_at] = params as [string, string, string, string, number];
          rows.set(kid, { kid, alg, public_jwk: JSON.parse(public_jwk), private_jwk, created_at, is_active: true });
          return { rows: [] };
        }
        return { rows: [] };
      },
    } as never;

    const jwks1 = await JwksService.create(undefined, pgDb);
    const kid1 = jwks1.getJwks().keys[0]?.kid;
    const token = jwks1.signJwt({
      sub: 'usr-123',
      name: 'Faris',
      email: 'faris@ruangkit.io',
      role: 'Administrator',
      jti: 'jti-abc',
      ttlSeconds: 3600,
    });

    const jwks2 = await JwksService.create(undefined, pgDb);
    const kid2 = jwks2.getJwks().keys[0]?.kid;
    expect(kid2).toBe(kid1);
    const verified = jwks2.verifyJwt(token);
    expect(verified?.sub).toBe('usr-123');
    expect(verified?.jti).toBe('jti-abc');
  });

  it('handles env JWK (with/without kid), corrupt JWK/DB, and all verifyJwt failure paths', async () => {
    const { privateKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
    const jwkNoKid = privateKey.export({ format: 'jwk' });

    const jwksFromEnvNoKid = new JwksService(JSON.stringify(jwkNoKid));
    expect(jwksFromEnvNoKid.getJwks().keys[0].kid).toHaveLength(16);

    const jwkWithKid = { ...jwkNoKid, kid: 'custom-kid' };
    const jwksWithKid = new JwksService(JSON.stringify(jwkWithKid));
    expect(jwksWithKid.getJwks().keys[0].kid).toBe('custom-kid');

    // Explicitly configured malformed JWK must not silently rotate/fallback.
    expect(() => new JwksService(JSON.stringify({ kty: 'RSA' }))).toThrow('AUTH_JWKS_PRIVATE_JWK');
    expect(() => new JwksService('{not-valid-json')).toThrow('AUTH_JWKS_PRIVATE_JWK');

    const rows = new Map<string, { kid: string; alg: string; public_jwk: unknown; private_jwk: string; created_at: number; is_active: boolean }>();
    const pgDb = {
      query: async (sql: string, params: unknown[] = []) => {
        if (sql.includes('WHERE kid = $1')) {
          const found = rows.get(params[0] as string);
          return { rows: found ? [found] : [] };
        }
        if (sql.includes('FROM jwks_keys')) {
          return { rows: [...rows.values()] };
        }
        if (sql.includes('UPDATE jwks_keys')) {
          for (const row of rows.values()) row.is_active = false;
          return { rows: [] };
        }
        if (sql.includes('INSERT INTO jwks_keys')) {
          const [kid, alg, public_jwk, private_jwk, created_at] = params as [string, string, string, string, number];
          rows.set(kid, { kid, alg, public_jwk: JSON.parse(public_jwk), private_jwk, created_at, is_active: true });
          return { rows: [] };
        }
        return { rows: [] };
      },
    } as never;
    const jwksDb1 = await JwksService.create(undefined, pgDb);
    const kid1 = jwksDb1.getJwks().keys[0].kid;
    const tokenBeforeRotation = jwksDb1.signJwt({
      sub: 'usr-rotation',
      name: 'Before Rotation',
      email: 'before@example.com',
      role: 'Member',
      jti: 'rotation-jti',
      ttlSeconds: 3600,
    });
    const jwksDb2 = await JwksService.create(undefined, pgDb);
    expect(jwksDb2.getJwks().keys[0].kid).toBe(kid1);
    expect(jwksDb2.verifyJwt(tokenBeforeRotation)?.sub).toBe('usr-rotation');

    const { privateKey: rotatedPrivate } = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
    const rotatedJwk = rotatedPrivate.export({ format: 'jwk' });
    await expect(JwksService.create(JSON.stringify({ ...rotatedJwk, kid: kid1 }), pgDb)).rejects.toThrow('kid collides');
    const jwksRotated = await JwksService.create(JSON.stringify(rotatedJwk), pgDb);
    expect(jwksRotated.getJwks().keys).toHaveLength(2);
    expect(jwksRotated.verifyJwt(tokenBeforeRotation)?.sub).toBe('usr-rotation');
    const newRotationToken = jwksRotated.signJwt({
      sub: 'usr-new',
      name: 'After Rotation',
      email: 'after@example.com',
      role: 'Member',
      jti: 'rotation-jti-new',
      ttlSeconds: 3600,
    });
    expect(jwksRotated.verifyJwt(newRotationToken)?.sub).toBe('usr-new');

    const brokenDb = {
      query: async () => {
        throw new Error('db broken');
      },
    } as never;
    await expect(JwksService.create(undefined, brokenDb)).rejects.toThrow('db broken');

    const validToken = jwksWithKid.signJwt({
      sub: 'u1',
      name: 'User',
      email: 'u@test.io',
      role: 'Administrator',
      jti: 'jti-1',
      ttlSeconds: 300,
    });
    expect(jwksWithKid.verifyJwt(validToken)?.sub).toBe('u1');

    expect(jwksWithKid.verifyJwt('bad')).toBeNull();
    expect(jwksWithKid.verifyJwt('a..c')).toBeNull();
    expect(jwksWithKid.verifyJwt('e30.e30.abc')).toBeNull();

    const unknownKidHdr = Buffer.from(
      JSON.stringify({ alg: 'ES256', typ: 'JWT', kid: 'other' })
    ).toString('base64url');
    expect(jwksWithKid.verifyJwt(`${unknownKidHdr}.e30.abc`)).toBeNull();

    const [h, p] = validToken.split('.');
    expect(jwksWithKid.verifyJwt(`${h}.${p}.AAAA`)).toBeNull();

    // Corrupt stored private_jwk_json in DB triggers fresh generation
    const corruptRowDb = openSqliteDatabase(':memory:');
    corruptRowDb
      .prepare('INSERT INTO jwks_keys (kid, private_jwk_json, created_at) VALUES (?, ?, ?)')
      .run('bad', '{not-jwk', '2026');
    const jwksCorruptRow = new JwksService(undefined);
    expect(jwksCorruptRow.getJwks().keys[0].kty).toBe('EC');
    corruptRowDb.close();

    // Cover Buffer.from signature decode catch path (1st call = header, 2nd call = sigB64)
    const origBufFrom = Buffer.from.bind(Buffer);
    const bufFromSpy = vi
      .spyOn(Buffer, 'from')
      .mockImplementationOnce(((...args: Parameters<typeof Buffer.from>) =>
        origBufFrom(...args)) as typeof Buffer.from)
      .mockImplementationOnce(() => {
        throw new Error('bad base64url');
      });
    expect(jwksWithKid.verifyJwt(`${h}.${p}.AAAA`)).toBeNull();
    bufFromSpy.mockRestore();

    const signClaims = (claims: Record<string, unknown>) => {
      const hdr = Buffer.from(
        JSON.stringify({ alg: 'ES256', typ: 'JWT', kid: 'custom-kid' })
      ).toString('base64url');
      const pay = Buffer.from(JSON.stringify(claims)).toString('base64url');
      const sig = crypto
        .sign('sha256', Buffer.from(`${hdr}.${pay}`, 'utf8'), {
          key: privateKey,
          dsaEncoding: 'ieee-p1363',
        })
        .toString('base64url');
      return `${hdr}.${pay}.${sig}`;
    };
    const badClaimsTok = signClaims({
      iss: 'wrong', aud: 'ruangkit-api', sub: 'u1', jti: 'j1', exp: 9999999999, iat: 1,
    });
    expect(jwksWithKid.verifyJwt(badClaimsTok)).toBeNull();

    const nowSec = Math.floor(Date.now() / 1000);
    const claimBase = { iss: 'ruangkit-cloud', aud: 'ruangkit-api', sub: 'u1', jti: 'j1', exp: nowSec + 300 };
    expect(jwksWithKid.verifyJwt(signClaims({ ...claimBase, iat: nowSec + 61 }))).toBeNull();
    expect(jwksWithKid.verifyJwt(signClaims({ ...claimBase, iat: nowSec, nbf: nowSec + 61 }))).toBeNull();
    expect(jwksWithKid.verifyJwt(signClaims({ ...claimBase, iat: nowSec, nbf: 'soon' }))).toBeNull();

    const expiredTok = jwksWithKid.signJwt({
      sub: 'u1',
      name: 'User',
      email: 'u@test.io',
      role: 'Administrator',
      jti: 'jti-exp',
      ttlSeconds: -10,
    });
    expect(jwksWithKid.verifyJwt(expiredTok)).toBeNull();

    const nonObjPayload = Buffer.from('[]').toString('base64url');
    const badArrayClaimsTok = (() => {
      const hdr = Buffer.from(
        JSON.stringify({ alg: 'ES256', typ: 'JWT', kid: 'custom-kid' })
      ).toString('base64url');
      const sig = crypto
        .sign('sha256', Buffer.from(`${hdr}.${nonObjPayload}`, 'utf8'), {
          key: privateKey,
          dsaEncoding: 'ieee-p1363',
        })
        .toString('base64url');
      return `${hdr}.${nonObjPayload}.${sig}`;
    })();
    expect(jwksWithKid.verifyJwt(badArrayClaimsTok)).toBeNull();
  });

  it('fails closed when stored active key decrypts to malformed JWK instead of regenerating', async () => {
    const { SecretStore } = await import('../../src/infrastructure/SecretStore.ts');
    const secrets = new SecretStore(crypto.randomBytes(32).toString('base64'));
    const malformedCipher = secrets.encrypt('{not-a-valid-ec-jwk');
    const pgDb = {
      query: async (sql: string) => {
        if (sql.includes('FROM jwks_keys')) {
          return { rows: [{ private_jwk: malformedCipher }] };
        }
        return { rows: [] };
      },
    } as never;

    await expect(JwksService.create(undefined, pgDb, secrets)).rejects.toThrow(/malformed/i);
  });
});
