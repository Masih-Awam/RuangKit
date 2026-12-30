import { createTraceparent, type ProblemDetail } from '@ruangkit/contracts';
import type {
  AppState,
  AuthUser,
  CoreConsoleResult,
  CoreDbInspection,
} from '@ruangkit/contracts';

export interface AuthResponse {
  token: string;
  tokenType?: 'Bearer';
  expiresIn?: number;
  jwksUri?: string;
  user: AuthUser;
  state: AppState;
}

export interface JwksPublicKey {
  kty: 'EC';
  crv: 'P-256';
  x: string;
  y: string;
  kid: string;
  use: 'sig';
  alg: 'ES256';
}

export interface JwksDocument {
  keys: JwksPublicKey[];
}

export class ApiProblemError extends Error {
  constructor(public readonly problem: ProblemDetail) {
    super(
      problem.status >= 500
        ? 'Internal service error. Check server logs using Trace ID.'
        : problem.detail || problem.title
    );
    this.name = 'ApiProblemError';
  }
}

function base64UrlToUint8Array(input: string): Uint8Array {
  const padded = input.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (input.length % 4)) % 4);
  const bin = atob(padded);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) {
    out[i] = bin.charCodeAt(i);
  }
  return out;
}

export async function fetchAuthJwks(
  jwksUri = '/.well-known/jwks.json',
  bustCache = false
): Promise<JwksDocument> {
  const safePath = jwksUri.startsWith('/') && !jwksUri.startsWith('//') ? jwksUri : '/.well-known/jwks.json';
  const url = bustCache
    ? `${safePath}${safePath.includes('?') ? '&' : '?'}t=${Date.now()}`
    : safePath;
  const res = await fetch(url, {
    method: 'GET',
    cache: 'no-store',
    headers: {
      traceparent: createTraceparent(),
      'Cache-Control': 'no-cache',
    },
  });
  if (!res.ok) {
    throw new Error('Failed to load JWKS public keys.');
  }
  const document = await res.json() as { keys?: unknown };
  if (!Array.isArray(document.keys)) throw new Error('JWKS document is malformed.');
  return document as JwksDocument;
}

async function verifyJwtWithJwks(token: string, jwksUri = '/.well-known/jwks.json'): Promise<boolean> {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) return false;

  const parts = token.split('.');
  if (parts.length !== 3) return false;
  const [headerB64, payloadB64, sigB64] = parts;

  let claims: { exp?: unknown; nbf?: unknown; iss?: unknown; aud?: unknown };
  try {
    claims = JSON.parse(new TextDecoder().decode(base64UrlToUint8Array(payloadB64))) as typeof claims;
  } catch { return false; }
  const now = Math.floor(Date.now() / 1000);
  if (typeof claims.exp !== 'number' || claims.exp <= now || (typeof claims.nbf === 'number' && claims.nbf > now) || claims.iss !== 'ruangkit-cloud' || claims.aud !== 'ruangkit-api') return false;

  let header: { alg?: string; typ?: string; kid?: string };
  try {
    const rawHeader = new TextDecoder().decode(base64UrlToUint8Array(headerB64));
    header = JSON.parse(rawHeader) as { alg?: string; typ?: string; kid?: string };
  } catch {
    return false;
  }

  if (header.alg !== 'ES256' || header.typ !== 'JWT' || !header.kid) {
    return false;
  }

  let jwks = await fetchAuthJwks(jwksUri, false);
  let matchingKey = jwks.keys.find((k) => k.kid === header.kid && k.alg === 'ES256' && k.kty === 'EC');
  if (!matchingKey) {
    // Re-fetch with cache-buster in case an intermediary proxy served a stale JWKS after server restart
    jwks = await fetchAuthJwks(jwksUri, true);
    matchingKey = jwks.keys.find((k) => k.kid === header.kid && k.alg === 'ES256' && k.kty === 'EC');
  }
  if (!matchingKey) {
    return false;
  }

  const cryptoKey = await subtle.importKey(
    'jwk',
    matchingKey,
    { name: 'ECDSA', namedCurve: 'P-256' },
    false,
    ['verify']
  );

  const signingBytes = new TextEncoder().encode(`${headerB64}.${payloadB64}`);
  const sigBytes = base64UrlToUint8Array(sigB64);
  return subtle.verify(
    { name: 'ECDSA', hash: 'SHA-256' },
    cryptoKey,
    sigBytes as BufferSource,
    signingBytes as BufferSource
  );
}

async function parseProblemResponse(res: Response, fallback: string): Promise<ProblemDetail> {
  const headerTrace = res.headers.get('traceparent') ?? undefined;
  const fallbackTraceId = headerTrace ? headerTrace.split('-')[1]?.slice(0, 8) : undefined;

  try {
    const body = (await res.json()) as Partial<ProblemDetail> & { error?: string };
    const status = typeof body.status === 'number' ? body.status : res.status;
    return {
      type: body.type || 'https://ruangkit.io/problems/request-error',
      title: status >= 500 ? 'Server Error' : body.title || 'Request Failed',
      status,
      detail:
        status >= 500
          ? 'Internal service error. Check server logs using Trace ID.'
          : body.detail || body.error || fallback,
      traceId: body.traceId || fallbackTraceId,
      fieldErrors: status >= 500 ? undefined : body.fieldErrors,
    };
  } catch {
    return {
      type: 'https://ruangkit.io/problems/request-error',
      title: res.status >= 500 ? 'Server Error' : 'Request Failed',
      status: res.status,
      detail:
        res.status >= 500
          ? 'Internal service error. Check server logs using Trace ID.'
          : fallback,
      traceId: fallbackTraceId,
    };
  }
}

function withAuthLock<T>(operation: () => Promise<T>): Promise<T> {
  const locks = typeof navigator !== 'undefined' ? navigator.locks : undefined;
  return locks ? locks.request('ruangkit-auth-refresh', operation) : operation();
}

async function performLoginRequest(email: string, password: string): Promise<AuthResponse> {
  const res = await fetch('/api/auth/login', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      traceparent: createTraceparent(),
    },
    body: JSON.stringify({ email, password }),
  });
  if (!res.ok) {
    throw new ApiProblemError(await parseProblemResponse(res, 'Sign in failed.'));
  }
  const auth = (await res.json()) as AuthResponse;
  const okSig = await verifyJwtWithJwks(auth.token, auth.jwksUri);
  if (!okSig) {
    throw new ApiProblemError({
      type: 'https://ruangkit.io/problems/invalid-jwks-signature',
      title: 'Unauthorized',
      status: 401,
      detail: 'JWT signature could not be verified against JWKS.',
    });
  }
  return auth;
}

export function loginRequest(email: string, password: string): Promise<AuthResponse> {
  return withAuthLock(() => performLoginRequest(email, password));
}

async function performRegisterRequest(
  name: string,
  email: string,
  password: string
): Promise<AuthResponse> {
  const res = await fetch('/api/auth/register', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      traceparent: createTraceparent(),
    },
    body: JSON.stringify({ name, email, password }),
  });
  if (!res.ok) {
    throw new ApiProblemError(await parseProblemResponse(res, 'Registration failed.'));
  }
  const auth = (await res.json()) as AuthResponse;
  const okSig = await verifyJwtWithJwks(auth.token, auth.jwksUri);
  if (!okSig) {
    throw new ApiProblemError({
      type: 'https://ruangkit.io/problems/invalid-jwks-signature',
      title: 'Unauthorized',
      status: 401,
      detail: 'JWT signature could not be verified against JWKS.',
    });
  }
  return auth;
}

export function registerRequest(name: string, email: string, password: string): Promise<AuthResponse> {
  return withAuthLock(() => performRegisterRequest(name, email, password));
}

let refreshInFlight: Promise<AuthResponse> | undefined;

async function performRefreshRequest(): Promise<AuthResponse> {
  const res = await fetch('/api/auth/refresh', {
    method: 'POST', credentials: 'same-origin', cache: 'no-store',
    headers: { traceparent: createTraceparent() },
  });
  if (!res.ok) throw new ApiProblemError(await parseProblemResponse(res, 'Session refresh failed.'));
  const auth = await res.json() as AuthResponse;
  if (!(await verifyJwtWithJwks(auth.token, auth.jwksUri))) {
    throw new ApiProblemError({ type: 'https://ruangkit.io/problems/invalid-jwks-signature', title: 'Unauthorized', status: 401, detail: 'JWT signature could not be verified against JWKS.' });
  }
  return auth;
}

export function refreshRequest(): Promise<AuthResponse> {
  if (refreshInFlight) return refreshInFlight;
  const refresh = () => performRefreshRequest();
  const locks = typeof navigator !== 'undefined' ? navigator.locks : undefined;
  refreshInFlight = (locks
    ? locks.request('ruangkit-auth-refresh', refresh)
    : refresh()).finally(() => { refreshInFlight = undefined; });
  return refreshInFlight;
}

export function logoutRequest(token: string): Promise<void> {
  return withAuthLock(async () => {
    await fetch('/api/auth/logout', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      traceparent: createTraceparent(),
    },
    }).catch(() => {});
  });
}

export async function inspectCoreDbRequest(
  token: string,
  coreId: string,
  table: string,
  limit = 25,
  signal?: AbortSignal
): Promise<CoreDbInspection> {
  const q = new URLSearchParams({ table, limit: String(limit) });
  const res = await fetch(`/api/cores/${encodeURIComponent(coreId)}/db?${q.toString()}`, {
    method: 'GET',
    headers: {
      Authorization: `Bearer ${token}`,
      traceparent: createTraceparent(),
    },
    signal,
  });
  if (!res.ok) {
    throw new ApiProblemError(await parseProblemResponse(res, 'Core DB inspect failed.'));
  }
  return (await res.json()) as CoreDbInspection;
}

export async function runCoreConsoleRequest(
  token: string,
  coreId: string,
  command: string,
  signal?: AbortSignal
): Promise<CoreConsoleResult> {
  const res = await fetch(`/api/cores/${encodeURIComponent(coreId)}/console`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
      traceparent: createTraceparent(),
    },
    body: JSON.stringify({ command }),
    signal,
  });
  if (!res.ok) {
    throw new ApiProblemError(await parseProblemResponse(res, 'Console command failed.'));
  }
  return (await res.json()) as CoreConsoleResult;
}
