import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { openSqliteDatabase } from '../../../../server/infrastructure/SqliteDatabase.ts';
import { JwksService } from '../../../../server/infrastructure/JwksService.ts';

describe('server/infrastructure/JwksService', () => {
  const dirs: string[] = [];

  afterEach(() => {
    vi.restoreAllMocks();
    for (const d of dirs) {
      fs.rmSync(d, { recursive: true, force: true });
    }
    dirs.length = 0;
  });

  it('persists ES256 signing key in SQLite across server restarts', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rk-jwks-'));
    dirs.push(tmpDir);
    const dbFile = path.join(tmpDir, 'jwks.db');

    const db1 = openSqliteDatabase(dbFile);
    const jwks1 = new JwksService(undefined, db1);
    const kid1 = jwks1.getJwks().keys[0]?.kid;
    const token = jwks1.signJwt({
      sub: 'usr-123',
      name: 'Faris',
      email: 'faris@ruangkit.io',
      role: 'Administrator',
      jti: 'jti-abc',
      ttlSeconds: 3600,
    });
    db1.close();

    const db2 = openSqliteDatabase(dbFile);
    const jwks2 = new JwksService(undefined, db2);
    const kid2 = jwks2.getJwks().keys[0]?.kid;
    expect(kid2).toBe(kid1);
    const verified = jwks2.verifyJwt(token);
    expect(verified?.sub).toBe('usr-123');
    expect(verified?.jti).toBe('jti-abc');
    db2.close();
  });

  it('handles env JWK (with/without kid), corrupt JWK/DB, and all verifyJwt failure paths', () => {
    const { privateKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
    const jwkNoKid = privateKey.export({ format: 'jwk' });

    const jwksFromEnvNoKid = new JwksService(JSON.stringify(jwkNoKid));
    expect(jwksFromEnvNoKid.getJwks().keys[0].kid).toHaveLength(16);

    const jwkWithKid = { ...jwkNoKid, kid: 'custom-kid' };
    const jwksWithKid = new JwksService(JSON.stringify(jwkWithKid));
    expect(jwksWithKid.getJwks().keys[0].kid).toBe('custom-kid');

    // Non-matching env JWK shape falls back to DB/generation
    const jwksWrongType = new JwksService(JSON.stringify({ kty: 'RSA' }));
    expect(jwksWrongType.getJwks().keys[0].kty).toBe('EC');

    const db = openSqliteDatabase(':memory:');
    const jwksDb1 = new JwksService('{not-valid-json', db);
    const kid1 = jwksDb1.getJwks().keys[0].kid;
    const jwksDb2 = new JwksService(undefined, db);
    expect(jwksDb2.getJwks().keys[0].kid).toBe(kid1);

    const brokenDb = {
      prepare: () => {
        throw new Error('db broken');
      },
    } as unknown as ReturnType<typeof openSqliteDatabase>;
    const jwksBroken = new JwksService(undefined, brokenDb);
    expect(jwksBroken.getJwks().keys).toHaveLength(1);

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
    const jwksCorruptRow = new JwksService(undefined, corruptRowDb);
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

    const badClaimsTok = (() => {
      const hdr = Buffer.from(
        JSON.stringify({ alg: 'ES256', typ: 'JWT', kid: 'custom-kid' })
      ).toString('base64url');
      const pay = Buffer.from(
        JSON.stringify({
          iss: 'wrong',
          aud: 'ruangkit-api',
          sub: 'u1',
          jti: 'j1',
          exp: 9999999999,
          iat: 1,
        })
      ).toString('base64url');
      const sig = crypto
        .sign('sha256', Buffer.from(`${hdr}.${pay}`, 'utf8'), {
          key: privateKey,
          dsaEncoding: 'ieee-p1363',
        })
        .toString('base64url');
      return `${hdr}.${pay}.${sig}`;
    })();
    expect(jwksWithKid.verifyJwt(badClaimsTok)).toBeNull();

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
    db.close();
  });
});
