import crypto, { type KeyObject } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { SecretStore } from './SecretStore.ts';
import type { AuthUser } from '../../src/types/iot.ts';

export interface PublicJwk {
  kty: 'EC';
  crv: 'P-256';
  x: string;
  y: string;
  kid: string;
  use: 'sig';
  alg: 'ES256';
}

export interface JwksDocument {
  keys: PublicJwk[];
}

export interface VerifiedJwtClaims {
  sub: string;
  name: string;
  email: string;
  role: AuthUser['role'];
  iss: string;
  aud: string;
  iat: number;
  exp: number;
  jti: string;
}

const JWT_ISSUER = 'ruangkit-cloud';
const JWT_AUDIENCE = 'ruangkit-api';

function computeEcThumbprintKid(jwk: { kty: string; crv: string; x: string; y: string }): string {
  const canonical = JSON.stringify({
    crv: jwk.crv,
    kty: jwk.kty,
    x: jwk.x,
    y: jwk.y,
  });
  return crypto.createHash('sha256').update(canonical).digest('base64url').slice(0, 16);
}

function encodeBase64UrlJson(obj: Record<string, unknown>): string {
  return Buffer.from(JSON.stringify(obj), 'utf8').toString('base64url');
}

function decodeBase64UrlJson<T>(segment: string): T | null {
  try {
    const text = Buffer.from(segment, 'base64url').toString('utf8');
    const parsed = JSON.parse(text) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    return parsed as T;
  } catch {
    return null;
  }
}

interface ParsedPrivateEcJwk {
  kty: 'EC';
  crv: 'P-256';
  x: string;
  y: string;
  d: string;
  kid: string;
}

function parsePrivateEcJwk(rawJson: string): { privateKey: KeyObject; publicJwk: PublicJwk } | null {
  try {
    const parsed = JSON.parse(rawJson) as Partial<ParsedPrivateEcJwk>;
    if (
      parsed.kty === 'EC' &&
      parsed.crv === 'P-256' &&
      typeof parsed.x === 'string' &&
      typeof parsed.y === 'string' &&
      typeof parsed.d === 'string'
    ) {
      const privateKey = crypto.createPrivateKey({
        key: {
          kty: 'EC',
          crv: 'P-256',
          x: parsed.x,
          y: parsed.y,
          d: parsed.d,
        },
        format: 'jwk',
      });
      const kid =
        typeof parsed.kid === 'string' && parsed.kid.trim()
          ? parsed.kid.trim()
          : computeEcThumbprintKid({ kty: 'EC', crv: 'P-256', x: parsed.x, y: parsed.y });
      return {
        privateKey,
        publicJwk: {
          kty: 'EC',
          crv: 'P-256',
          x: parsed.x,
          y: parsed.y,
          kid,
          use: 'sig',
          alg: 'ES256',
        },
      };
    }
  } catch {
    // Invalid JWK JSON; ignore
  }
  return null;
}

export class JwksService {
  private readonly activeKid: string;
  private readonly privateKey: KeyObject;
  private readonly publicJwks: PublicJwk[] = [];
  private readonly publicKeysByKid = new Map<string, KeyObject>();

  constructor(privateJwkJson = process.env.AUTH_JWKS_PRIVATE_JWK, db?: DatabaseSync) {
    const secrets = new SecretStore();
    if (db) secrets.migrateColumn(db, 'jwks_keys', 'private_jwk_json');
    let loadedPrivate: KeyObject | null = null;
    let loadedPublicJwk: PublicJwk | null = null;

    if (privateJwkJson && privateJwkJson.trim()) {
      const parsed = parsePrivateEcJwk(privateJwkJson);
      if (parsed) {
        loadedPrivate = parsed.privateKey;
        loadedPublicJwk = parsed.publicJwk;
      }
    }

    // Load previously persisted ES256 keypair from SQLite so kid & sessions survive server restarts
    if ((!loadedPrivate || !loadedPublicJwk) && db) {
      try {
        const row = db
          .prepare('SELECT private_jwk_json FROM jwks_keys ORDER BY created_at DESC LIMIT 1')
          .get() as { private_jwk_json?: string } | undefined;
        if (row?.private_jwk_json) {
          const parsed = parsePrivateEcJwk(secrets.decrypt(row.private_jwk_json));
          if (parsed) {
            loadedPrivate = parsed.privateKey;
            loadedPublicJwk = parsed.publicJwk;
          }
        }
      } catch {
        // Fallback to generating a fresh keypair below
      }
    }

    if (!loadedPrivate || !loadedPublicJwk) {
      const { privateKey, publicKey } = crypto.generateKeyPairSync('ec', {
        namedCurve: 'prime256v1',
      });
      const exportedPriv = privateKey.export({ format: 'jwk' }) as {
        kty: string;
        crv: string;
        x: string;
        y: string;
        d: string;
      };
      const exportedPub = publicKey.export({ format: 'jwk' }) as {
        kty: string;
        crv: string;
        x: string;
        y: string;
      };
      const kid = computeEcThumbprintKid(exportedPub);
      loadedPrivate = privateKey;
      loadedPublicJwk = {
        kty: 'EC',
        crv: 'P-256',
        x: exportedPub.x,
        y: exportedPub.y,
        kid,
        use: 'sig',
        alg: 'ES256',
      };

      if (db) {
        try {
          const persistedPayload = JSON.stringify({
            kty: 'EC',
            crv: 'P-256',
            x: exportedPriv.x,
            y: exportedPriv.y,
            d: exportedPriv.d,
            kid,
          });
          db.prepare(
            'INSERT OR REPLACE INTO jwks_keys (kid, private_jwk_json, created_at) VALUES (?, ?, ?)'
          ).run(kid, secrets.encrypt(persistedPayload), new Date().toISOString());
        } catch {
          // Non-fatal: continue with in-memory keypair
        }
      }
    }

    this.activeKid = loadedPublicJwk.kid;
    this.privateKey = loadedPrivate;
    this.publicJwks.push(loadedPublicJwk);
    this.publicKeysByKid.set(
      loadedPublicJwk.kid,
      crypto.createPublicKey({ key: { ...loadedPublicJwk } as crypto.JsonWebKey, format: 'jwk' })
    );
  }

  getJwks(): JwksDocument {
    return {
      keys: this.publicJwks.map((k) => ({ ...k })),
    };
  }

  signJwt(input: {
    sub: string;
    name: string;
    email: string;
    role: AuthUser['role'];
    jti: string;
    ttlSeconds: number;
  }): string {
    const nowSec = Math.floor(Date.now() / 1000);
    const header = encodeBase64UrlJson({
      alg: 'ES256',
      typ: 'JWT',
      kid: this.activeKid,
    });
    const payload = encodeBase64UrlJson({
      sub: input.sub,
      name: input.name,
      email: input.email,
      role: input.role,
      iss: JWT_ISSUER,
      aud: JWT_AUDIENCE,
      iat: nowSec,
      exp: nowSec + input.ttlSeconds,
      jti: input.jti,
    });
    const signingInput = `${header}.${payload}`;
    const signature = crypto
      .sign('sha256', Buffer.from(signingInput, 'utf8'), {
        key: this.privateKey,
        dsaEncoding: 'ieee-p1363',
      })
      .toString('base64url');
    return `${signingInput}.${signature}`;
  }

  verifyJwt(token: string): VerifiedJwtClaims | null {
    const parts = token.split('.');
    if (parts.length !== 3 || parts.some((p) => p.length === 0)) return null;

    const [headerB64, payloadB64, sigB64] = parts;
    const header = decodeBase64UrlJson<{ alg?: unknown; typ?: unknown; kid?: unknown }>(headerB64);
    if (!header || header.alg !== 'ES256' || header.typ !== 'JWT' || typeof header.kid !== 'string') {
      return null;
    }

    const pubKey = this.publicKeysByKid.get(header.kid);
    if (!pubKey) return null;

    let sigBytes: Buffer;
    try {
      sigBytes = Buffer.from(sigB64, 'base64url');
    } catch {
      return null;
    }

    const verified = crypto.verify(
      'sha256',
      Buffer.from(`${headerB64}.${payloadB64}`, 'utf8'),
      { key: pubKey, dsaEncoding: 'ieee-p1363' },
      sigBytes
    );
    if (!verified) return null;

    const claims = decodeBase64UrlJson<Partial<VerifiedJwtClaims>>(payloadB64);
    if (
      !claims ||
      claims.iss !== JWT_ISSUER ||
      claims.aud !== JWT_AUDIENCE ||
      typeof claims.sub !== 'string' ||
      !claims.sub ||
      typeof claims.jti !== 'string' ||
      !claims.jti ||
      typeof claims.exp !== 'number' ||
      typeof claims.iat !== 'number'
    ) {
      return null;
    }

    const nowSec = Math.floor(Date.now() / 1000);
    if (claims.exp <= nowSec) return null;

    return claims as VerifiedJwtClaims;
  }
}
