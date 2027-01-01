import crypto from 'node:crypto';

export interface NexusOidcConfig {
  issuer: string;
  clientId: string;
}

export interface NexusDiscoveryDoc {
  issuer: string;
  device_authorization_endpoint: string;
  token_endpoint: string;
  jwks_uri: string;
  userinfo_endpoint: string;
  revocation_endpoint?: string;
}

export interface NexusDeviceStartResult {
  deviceCode: string;
  userCode: string;
  verificationUri: string;
  verificationUriComplete?: string;
  expiresIn: number;
  interval: number;
}

export interface NexusVerifiedIdentity {
  issuer: string;
  sub: string;
  email: string;
  name: string;
}

export type NexusPollResult =
  | { status: 'pending'; slowDown?: boolean }
  | { status: 'denied' }
  | { status: 'expired' }
  | { status: 'complete'; identity: NexusVerifiedIdentity };

const DEFAULT_ISSUER = 'https://masihawam.com/oidc';
const DEFAULT_CLIENT_ID = 'ruangkit';
const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]', '::1']);

export function loadNexusOidcConfig(env: NodeJS.ProcessEnv = process.env): NexusOidcConfig {
  const rawIssuer = (env.NEXUS_OIDC_ISSUER || DEFAULT_ISSUER).trim().replace(/\/+$/, '');
  const clientId = (env.NEXUS_OIDC_CLIENT_ID || DEFAULT_CLIENT_ID).trim();
  const parsed = new URL(rawIssuer);
  const isLoopback = LOOPBACK_HOSTS.has(parsed.hostname.toLowerCase());
  if (parsed.protocol !== 'https:' && !(parsed.protocol === 'http:' && isLoopback)) {
    throw new Error('NEXUS_OIDC_ISSUER must use https:// (http:// is only allowed for loopback)');
  }
  return { issuer: rawIssuer, clientId };
}

function validateEndpoint(rawUrl: string | undefined, expectedOrigin: string, label: string): string {
  if (!rawUrl || typeof rawUrl !== 'string') {
    throw new Error(`Nexus discovery missing ${label}`);
  }
  const u = new URL(rawUrl);
  if (u.origin !== expectedOrigin) {
    throw new Error(`Nexus ${label} origin mismatch`);
  }
  return u.toString();
}

function decodeBase64UrlJson<T>(segment: string): T {
  const padded = segment.replace(/-/g, '+').replace(/_/g, '/');
  return JSON.parse(Buffer.from(padded, 'base64').toString('utf8')) as T;
}

export class NexusOidcClient {
  private readonly cfg: NexusOidcConfig;
  private discoveryCache: NexusDiscoveryDoc | null = null;
  private jwksCache = new Map<string, crypto.KeyObject>();

  constructor(cfg: NexusOidcConfig = loadNexusOidcConfig()) {
    this.cfg = cfg;
  }

  getConfig(): NexusOidcConfig {
    return this.cfg;
  }

  async discover(force = false): Promise<NexusDiscoveryDoc> {
    if (this.discoveryCache && !force) return this.discoveryCache;
    const url = `${this.cfg.issuer}/.well-known/openid-configuration`;
    const res = await fetch(url, { redirect: 'manual', headers: { Accept: 'application/json' } });
    if (res.status >= 300 && res.status < 400) {
      throw new Error('Nexus discovery refused HTTP redirect');
    }
    if (!res.ok) {
      throw new Error(`Nexus discovery failed with HTTP ${res.status}`);
    }
    const raw = (await res.json()) as Partial<NexusDiscoveryDoc>;
    const normalizedDocIssuer = (raw.issuer || '').replace(/\/+$/, '');
    if (normalizedDocIssuer !== this.cfg.issuer) {
      throw new Error(`Nexus discovery issuer mismatch: ${normalizedDocIssuer}`);
    }
    const expectedOrigin = new URL(this.cfg.issuer).origin;
    const doc: NexusDiscoveryDoc = {
      issuer: normalizedDocIssuer,
      device_authorization_endpoint: validateEndpoint(raw.device_authorization_endpoint, expectedOrigin, 'device_authorization_endpoint'),
      token_endpoint: validateEndpoint(raw.token_endpoint, expectedOrigin, 'token_endpoint'),
      jwks_uri: validateEndpoint(raw.jwks_uri, expectedOrigin, 'jwks_uri'),
      userinfo_endpoint: validateEndpoint(raw.userinfo_endpoint, expectedOrigin, 'userinfo_endpoint'),
      revocation_endpoint: raw.revocation_endpoint
        ? validateEndpoint(raw.revocation_endpoint, expectedOrigin, 'revocation_endpoint')
        : undefined,
    };
    this.discoveryCache = doc;
    return doc;
  }

  async startDeviceAuthorization(): Promise<NexusDeviceStartResult> {
    const doc = await this.discover();
    const body = new URLSearchParams({
      client_id: this.cfg.clientId,
      scope: 'openid email profile',
    });
    const res = await fetch(doc.device_authorization_endpoint, {
      method: 'POST',
      redirect: 'manual',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
      body: body.toString(),
    });
    if (!res.ok) {
      throw new Error(`Nexus device authorization failed with HTTP ${res.status}`);
    }
    const data = (await res.json()) as {
      device_code: string;
      user_code: string;
      verification_uri: string;
      verification_uri_complete?: string;
      expires_in?: number;
      interval?: number;
    };
    if (!data.device_code || !data.user_code || !data.verification_uri) {
      throw new Error('Invalid Nexus device authorization response');
    }
    const expectedOrigin = new URL(this.cfg.issuer).origin;
    if (new URL(data.verification_uri).origin !== expectedOrigin) {
      throw new Error('Untrusted verification_uri origin from Nexus');
    }
    if (data.verification_uri_complete && new URL(data.verification_uri_complete).origin !== expectedOrigin) {
      throw new Error('Untrusted verification_uri_complete origin from Nexus');
    }
    return {
      deviceCode: data.device_code,
      userCode: data.user_code,
      verificationUri: data.verification_uri,
      verificationUriComplete: data.verification_uri_complete,
      expiresIn: Math.max(60, Math.min(1800, Number(data.expires_in) || 600)),
      interval: Math.max(2, Math.min(30, Number(data.interval) || 5)),
    };
  }

  async pollDeviceToken(deviceCode: string): Promise<NexusPollResult> {
    const doc = await this.discover();
    const body = new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:device_code',
      device_code: deviceCode,
      client_id: this.cfg.clientId,
    });
    const res = await fetch(doc.token_endpoint, {
      method: 'POST',
      redirect: 'manual',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
      body: body.toString(),
    });
    const payload = (await res.json().catch(() => ({}))) as {
      error?: string;
      access_token?: string;
      refresh_token?: string;
      id_token?: string;
    };
    if (!res.ok) {
      if (payload.error === 'authorization_pending') return { status: 'pending' };
      if (payload.error === 'slow_down') return { status: 'pending', slowDown: true };
      if (payload.error === 'access_denied') return { status: 'denied' };
      if (payload.error === 'expired_token') return { status: 'expired' };
      throw new Error(`Nexus token poll failed: ${payload.error || res.status}`);
    }
    if (!payload.access_token) {
      throw new Error('Nexus token response missing access_token');
    }
    try {
      const identity = await this.verifyIdentity(doc, payload.access_token, payload.id_token);
      return { status: 'complete', identity };
    } finally {
      await this.revokeBestEffort(doc, payload.access_token, payload.refresh_token);
    }
  }

  private async resolveJwk(jwksUri: string, kid: string, forceRefresh = false): Promise<crypto.KeyObject> {
    if (!forceRefresh && this.jwksCache.has(kid)) {
      return this.jwksCache.get(kid)!;
    }
    const res = await fetch(jwksUri, { redirect: 'manual', headers: { Accept: 'application/json' } });
    if (!res.ok) throw new Error(`Failed to fetch Nexus JWKS (${res.status})`);
    const { keys = [] } = (await res.json()) as { keys?: Array<Record<string, unknown> & { kid?: string; alg?: string }> };
    this.jwksCache.clear();
    for (const jwk of keys) {
      if (jwk.kid) {
        this.jwksCache.set(jwk.kid, crypto.createPublicKey({ key: jwk as never, format: 'jwk' }));
      }
    }
    const found = this.jwksCache.get(kid);
    if (!found) throw new Error(`Signing key ${kid} not found in Nexus JWKS`);
    return found;
  }

  private async verifyIdToken(doc: NexusDiscoveryDoc, idToken: string): Promise<{ sub: string; email?: string }> {
    const parts = idToken.split('.');
    if (parts.length !== 3) throw new Error('Malformed Nexus id_token');
    const [hB64, pB64, sB64] = parts;
    const header = decodeBase64UrlJson<{ alg?: string; kid?: string }>(hB64);
    if (!['RS256', 'ES256'].includes(header.alg || '') || !header.kid) {
      throw new Error('Unsupported Nexus id_token algorithm or missing kid');
    }
    const key = await this.resolveJwk(doc.jwks_uri, header.kid);
    const sig = Buffer.from(sB64.replace(/-/g, '+').replace(/_/g, '/'), 'base64');
    const valid = crypto.verify(
      header.alg === 'RS256' ? 'RSA-SHA256' : 'sha256',
      Buffer.from(`${hB64}.${pB64}`),
      header.alg === 'ES256' ? { key, dsaEncoding: 'ieee-p1363' } : key,
      sig
    );
    if (!valid) throw new Error('Invalid Nexus id_token signature');

    const claims = decodeBase64UrlJson<{
      iss?: string;
      aud?: string | string[];
      azp?: string;
      sub?: string;
      exp?: number;
      email?: string;
    }>(pB64);
    if ((claims.iss || '').replace(/\/+$/, '') !== doc.issuer) {
      throw new Error('Nexus id_token issuer mismatch');
    }
    const audList = Array.isArray(claims.aud) ? claims.aud : claims.aud ? [claims.aud] : [];
    if (!audList.includes(this.cfg.clientId)) {
      throw new Error('Nexus id_token audience mismatch');
    }
    if (audList.length > 1 && claims.azp !== this.cfg.clientId) {
      throw new Error('Nexus id_token azp mismatch');
    }
    const nowSec = Math.floor(Date.now() / 1000);
    if (!claims.exp || claims.exp + 60 < nowSec) {
      throw new Error('Nexus id_token expired');
    }
    if (!claims.sub) throw new Error('Nexus id_token missing sub');
    return { sub: claims.sub, email: claims.email };
  }

  private async verifyIdentity(
    doc: NexusDiscoveryDoc,
    accessToken: string,
    idToken?: string
  ): Promise<NexusVerifiedIdentity> {
    const idClaims = idToken ? await this.verifyIdToken(doc, idToken) : null;
    const res = await fetch(doc.userinfo_endpoint, {
      redirect: 'manual',
      headers: { Authorization: `Bearer ${accessToken}`, Accept: 'application/json' },
    });
    if (!res.ok) {
      throw new Error(`Nexus userinfo failed with HTTP ${res.status}`);
    }
    const info = (await res.json()) as {
      sub?: string;
      email?: string;
      email_verified?: boolean;
      name?: string;
    };
    if (!info.sub || !info.email) {
      throw new Error('Nexus userinfo missing required sub or email');
    }
    if (info.email_verified === false) {
      throw new Error('Nexus account email is not verified');
    }
    if (idClaims && idClaims.sub !== info.sub) {
      throw new Error('Nexus id_token and userinfo subject mismatch');
    }
    return {
      issuer: doc.issuer,
      sub: info.sub,
      email: info.email.trim().toLowerCase(),
      name: (info.name || info.email.split('@')[0] || 'RuangKit User').trim(),
    };
  }

  private async revokeBestEffort(doc: NexusDiscoveryDoc, accessToken: string, refreshToken?: string): Promise<void> {
    if (!doc.revocation_endpoint) return;
    for (const token of [refreshToken, accessToken]) {
      if (!token) continue;
      await fetch(doc.revocation_endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ token, client_id: this.cfg.clientId }).toString(),
      }).catch(() => undefined);
    }
  }
}
