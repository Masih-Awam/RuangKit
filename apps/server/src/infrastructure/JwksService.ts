import crypto, { type KeyObject } from 'node:crypto';
import type { PostgresDatabase } from './PostgresDatabase.ts';
import { SecretStore } from './SecretStore.ts';
import type { AuthUser } from '@ruangkit/contracts';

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
  nbf?: number;
  exp: number;
  jti: string;
}

const JWT_ISSUER = 'ruangkit-cloud';
const JWT_AUDIENCE = 'ruangkit-api';
const JWT_CLOCK_SKEW_SECONDS = 60;
const MAX_VERIFY_KEYS = 8;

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

  constructor(privateJwkJson = process.env.AUTH_JWKS_PRIVATE_JWK) {
    let loadedPrivate: KeyObject | null = null;
    let loadedPublicJwk: PublicJwk | null = null;

    const envJwkPresent = Boolean(privateJwkJson?.trim());
    if (envJwkPresent) {
      const parsed = parsePrivateEcJwk(privateJwkJson!);
      if (!parsed) {
        throw new Error("AUTH_JWKS_PRIVATE_JWK is set but is not a valid ES256 P-256 private JWK.");
      }
      loadedPrivate = parsed.privateKey;
      loadedPublicJwk = parsed.publicJwk;
    }

    if (!loadedPrivate || !loadedPublicJwk) {
      const { privateKey, publicKey } = crypto.generateKeyPairSync("ec", {
        namedCurve: "prime256v1",
      });
      const exportedPub = publicKey.export({ format: "jwk" }) as {
        kty: string;
        crv: string;
        x: string;
        y: string;
      };
      const kid = computeEcThumbprintKid(exportedPub);
      loadedPrivate = privateKey;
      loadedPublicJwk = {
        kty: "EC",
        crv: "P-256",
        x: String(exportedPub.x),
        y: String(exportedPub.y),
        use: "sig",
        alg: "ES256",
        kid,
      };
    }

    this.activeKid = loadedPublicJwk.kid;
    this.privateKey = loadedPrivate;
    this.publicJwks.push(loadedPublicJwk);
    this.publicKeysByKid.set(
      loadedPublicJwk.kid,
      crypto.createPublicKey({ key: { ...loadedPublicJwk } as crypto.webcrypto.JsonWebKey, format: "jwk" })
    );
  }

  static async create(
    privateJwkJson = process.env.AUTH_JWKS_PRIVATE_JWK,
    db?: PostgresDatabase,
    secrets = new SecretStore()
  ): Promise<JwksService> {
    if (!db) return new JwksService(privateJwkJson);

    let loadedPrivate: KeyObject | null = null;
    let loadedPublicJwk: PublicJwk | null = null;
    const persistedKeys: Array<{ privateKey: KeyObject; publicJwk: PublicJwk }> = [];

    const envJwkPresent = Boolean(privateJwkJson?.trim());
    if (envJwkPresent) {
      const parsed = parsePrivateEcJwk(privateJwkJson!);
      if (!parsed) {
        throw new Error("AUTH_JWKS_PRIVATE_JWK is set but is not a valid ES256 P-256 private JWK.");
      }
      loadedPrivate = parsed.privateKey;
      loadedPublicJwk = parsed.publicJwk;
      const existingByKid = await db.query<{ private_jwk: string }>(
        "SELECT private_jwk FROM jwks_keys WHERE kid = $1 LIMIT 1",
        [loadedPublicJwk.kid]
      );
      if (existingByKid.rows[0]?.private_jwk) {
        const existingParsed = parsePrivateEcJwk(secrets.decrypt(existingByKid.rows[0].private_jwk));
        if (
          existingParsed &&
          (existingParsed.publicJwk.x !== loadedPublicJwk.x || existingParsed.publicJwk.y !== loadedPublicJwk.y)
        ) {
          throw new Error(`AUTH_JWKS_PRIVATE_JWK kid collides with a different persisted key (${loadedPublicJwk.kid}).`);
        }
      }
      await db.query(
        `INSERT INTO jwks_keys (kid, alg, public_jwk, private_jwk, created_at, is_active)
         VALUES ($1, $2, $3::jsonb, $4, $5, TRUE)
         ON CONFLICT (kid) DO NOTHING`,
        [
          loadedPublicJwk.kid,
          "ES256",
          JSON.stringify(loadedPublicJwk),
          secrets.encrypt(privateJwkJson!),
          Date.now(),
        ]
      );
    }

    const rows = await db.query<{ private_jwk: string }>(
      "SELECT private_jwk FROM jwks_keys ORDER BY created_at DESC LIMIT $1",
      [MAX_VERIFY_KEYS]
    );
    for (const row of rows.rows) {
      if (!row.private_jwk) {
        throw new Error('Stored JWKS row is missing private_jwk; refusing to regenerate signing key.');
      }
      // Fail closed if decryption or JWK parsing fails (e.g. wrong RUANGKIT_SECRET_KEY or corrupt row)
      const decrypted = secrets.decrypt(row.private_jwk);
      const parsed = parsePrivateEcJwk(decrypted);
      if (!parsed) {
        throw new Error('Stored JWKS private key is malformed; refusing to regenerate signing key.');
      }
      if (!persistedKeys.some((entry) => entry.publicJwk.kid === parsed.publicJwk.kid)) {
        persistedKeys.push(parsed);
      }
    }

    if (!loadedPrivate && persistedKeys.length > 0) {
      loadedPrivate = persistedKeys[0].privateKey;
      loadedPublicJwk = persistedKeys[0].publicJwk;
    }

    if (!loadedPrivate || !loadedPublicJwk) {
      const { privateKey, publicKey } = crypto.generateKeyPairSync("ec", {
        namedCurve: "prime256v1",
      });
      const exportedPriv = privateKey.export({ format: "jwk" }) as Record<string, unknown>;
      const exportedPub = publicKey.export({ format: "jwk" }) as {
        kty: string;
        crv: string;
        x: string;
        y: string;
      };
      const kid = computeEcThumbprintKid(exportedPub);
      loadedPrivate = privateKey;
      loadedPublicJwk = {
        kty: "EC",
        crv: "P-256",
        x: String(exportedPub.x),
        y: String(exportedPub.y),
        use: "sig",
        alg: "ES256",
        kid,
      };
      const persistedPayload = JSON.stringify({
        kty: "EC",
        crv: "P-256",
        x: exportedPriv.x,
        y: exportedPriv.y,
        d: exportedPriv.d,
        kid,
      });
      await db.query(
        `INSERT INTO jwks_keys (kid, alg, public_jwk, private_jwk, created_at, is_active)
         VALUES ($1, $2, $3::jsonb, $4, $5, TRUE)
         ON CONFLICT (kid) DO UPDATE SET private_jwk = EXCLUDED.private_jwk, is_active = TRUE`,
        [kid, "ES256", JSON.stringify(loadedPublicJwk), secrets.encrypt(persistedPayload), Date.now()]
      );
    }

    const svc = new JwksService(JSON.stringify({
      ...(loadedPrivate.export({ format: "jwk" }) as Record<string, unknown>),
      kid: loadedPublicJwk.kid,
    }));
    for (const persisted of persistedKeys) {
      if (!svc.publicKeysByKid.has(persisted.publicJwk.kid)) {
        svc.publicJwks.push(persisted.publicJwk);
        svc.publicKeysByKid.set(
          persisted.publicJwk.kid,
          crypto.createPublicKey({ key: { ...persisted.publicJwk } as crypto.webcrypto.JsonWebKey, format: "jwk" })
        );
      }
    }
    return svc;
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
      typeof claims.iat !== 'number' ||
      (claims.nbf !== undefined && typeof claims.nbf !== 'number')
    ) {
      return null;
    }

    const nowSec = Math.floor(Date.now() / 1000);
    if (
      claims.exp <= nowSec ||
      claims.iat > nowSec + JWT_CLOCK_SKEW_SECONDS ||
      (typeof claims.nbf === 'number' && claims.nbf > nowSec + JWT_CLOCK_SKEW_SECONDS)
    ) {
      return null;
    }

    return claims as VerifiedJwtClaims;
  }
}
