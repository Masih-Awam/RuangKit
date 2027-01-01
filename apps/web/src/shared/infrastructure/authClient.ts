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
  const insecureHttpContext =
    typeof window !== 'undefined' && window.isSecureContext === false;
  if (!subtle && !insecureHttpContext) return false;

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

  // Browsers disable Web Crypto (`crypto.subtle`) on plain HTTP non-localhost
  // origins (e.g. LAN/Tailscale IPs). Still enforce structure, claims, and kid
  // membership above; the backend verifies the ES256 signature on every API call.
  if (!subtle) {
    return true;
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
let authEpoch = 0;

async function performRefreshRequest(): Promise<AuthResponse> {
  const epochAtStart = authEpoch;
  const res = await fetch('/api/auth/refresh', {
    method: 'POST', credentials: 'same-origin', cache: 'no-store',
    headers: { traceparent: createTraceparent() },
  });
  if (!res.ok) throw new ApiProblemError(await parseProblemResponse(res, 'Session refresh failed.'));
  const auth = await res.json() as AuthResponse;
  if (epochAtStart !== authEpoch) {
    throw new ApiProblemError({
      type: 'https://ruangkit.io/problems/session-invalidated',
      title: 'Unauthorized',
      status: 401,
      detail: 'Session was logged out while refreshing.',
    });
  }
  if (!(await verifyJwtWithJwks(auth.token, auth.jwksUri))) {
    throw new ApiProblemError({ type: 'https://ruangkit.io/problems/invalid-jwks-signature', title: 'Unauthorized', status: 401, detail: 'JWT signature could not be verified against JWKS.' });
  }
  if (epochAtStart !== authEpoch) {
    throw new ApiProblemError({
      type: 'https://ruangkit.io/problems/session-invalidated',
      title: 'Unauthorized',
      status: 401,
      detail: 'Session was logged out while refreshing.',
    });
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
  authEpoch += 1;
  refreshInFlight = undefined;
  return withAuthLock(async () => {
    const res = await fetch('/api/auth/logout', {
      method: 'POST',
      credentials: 'same-origin',
      headers: {
        Authorization: `Bearer ${token}`,
        traceparent: createTraceparent(),
      },
    });
    if (!res.ok) {
      throw new ApiProblemError(await parseProblemResponse(res, 'Sign out failed.'));
    }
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

// ---- Local Tuya IR proxy (Core remains sole IR/protocol/storage authority) ----

function coreIrUrl(coreId: string, suffix: string): string {
  return `/api/cores/${encodeURIComponent(coreId)}/tuya/ir/${suffix}`;
}

async function coreIrRequest<T>(
  token: string,
  coreId: string,
  method: 'GET' | 'POST' | 'PATCH' | 'DELETE',
  suffix: string,
  body?: unknown,
  signal?: AbortSignal
): Promise<T> {
  const res = await fetch(coreIrUrl(coreId, suffix), {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      traceparent: createTraceparent(),
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
    signal,
  });
  if (!res.ok) {
    throw new ApiProblemError(await parseProblemResponse(res, 'Tuya IR request failed.'));
  }
  return (await res.json()) as T;
}

export function listTuyaIrRemotesRequest(token: string, coreId: string, deviceId: string, signal?: AbortSignal) {
  return coreIrRequest<import('@ruangkit/contracts').TuyaIrRemoteListResponse>(
    token, coreId, 'GET', `remotes?deviceId=${encodeURIComponent(deviceId)}`, undefined, signal
  );
}

export function createTuyaIrRemoteRequest(
  token: string,
  coreId: string,
  deviceId: string,
  name: string,
  signal?: AbortSignal,
  remoteType?: import('@ruangkit/contracts').TuyaIrRemoteType
) {
  return coreIrRequest<import('@ruangkit/contracts').TuyaIrRemote>(
    token,
    coreId,
    'POST',
    'remotes',
    { deviceId, name, ...(remoteType ? { remoteType } : {}) },
    signal
  );
}

export function renameTuyaIrRemoteRequest(token: string, coreId: string, remoteId: string, name: string, signal?: AbortSignal) {
  return coreIrRequest<import('@ruangkit/contracts').TuyaIrRemote>(
    token, coreId, 'PATCH', `remotes/${encodeURIComponent(remoteId)}`, { name }, signal
  );
}

export function deleteTuyaIrRemoteRequest(token: string, coreId: string, remoteId: string, signal?: AbortSignal) {
  return coreIrRequest<{ ok: boolean; id: string; removed: boolean }>(
    token, coreId, 'DELETE', `remotes/${encodeURIComponent(remoteId)}`, undefined, signal
  );
}

export function listTuyaIrCodesRequest(token: string, coreId: string, remoteId: string, signal?: AbortSignal) {
  return coreIrRequest<import('@ruangkit/contracts').TuyaIrCodeListResponse>(
    token, coreId, 'GET', `remotes/${encodeURIComponent(remoteId)}/codes`, undefined, signal
  );
}

export function createTuyaIrCodeRequest(
  token: string, coreId: string, remoteId: string,
  payload: { commandName: string; rawCode: string; head?: string; overwrite?: boolean },
  signal?: AbortSignal
) {
  return coreIrRequest<import('@ruangkit/contracts').TuyaIrCode>(
    token, coreId, 'POST', `remotes/${encodeURIComponent(remoteId)}/codes`, payload, signal
  );
}

export function renameTuyaIrCodeRequest(token: string, coreId: string, codeId: string, commandName: string, signal?: AbortSignal) {
  return coreIrRequest<import('@ruangkit/contracts').TuyaIrCode>(
    token, coreId, 'PATCH', `codes/${encodeURIComponent(codeId)}`, { commandName }, signal
  );
}

export function deleteTuyaIrCodeRequest(token: string, coreId: string, codeId: string, signal?: AbortSignal) {
  return coreIrRequest<{ ok: boolean; id: string; removed?: boolean }>(
    token, coreId, 'DELETE', `codes/${encodeURIComponent(codeId)}`, undefined, signal
  );
}

export function sendTuyaIrCodeRequest(
  token: string, coreId: string, codeId: string, requestId?: string, signal?: AbortSignal
) {
  const payload = { value: 'press' as const, ...(requestId ? { requestId } : {}) };
  return coreIrRequest<import('@ruangkit/contracts').TuyaIrCommandResponse>(
    token, coreId, 'POST', `codes/${encodeURIComponent(codeId)}/send`, payload, signal
  );
}

export function learnTuyaIrRequest(
  token: string, coreId: string,
  payload: import('@ruangkit/contracts').TuyaIrLearnRequest,
  signal?: AbortSignal
) {
  return coreIrRequest<import('@ruangkit/contracts').TuyaIrOperation>(token, coreId, 'POST', 'learn', payload, signal);
}

export function listTuyaIrOperationsRequest(token: string, coreId: string, deviceId: string, signal?: AbortSignal) {
  return coreIrRequest<import('@ruangkit/contracts').TuyaIrOperationListResponse>(
    token, coreId, 'GET', `operations?deviceId=${encodeURIComponent(deviceId)}&limit=20`, undefined, signal
  );
}

export function getTuyaIrOperationRequest(token: string, coreId: string, operationId: string, signal?: AbortSignal) {
  return coreIrRequest<import('@ruangkit/contracts').TuyaIrOperation>(
    token, coreId, 'GET', `operations/${encodeURIComponent(operationId)}`, undefined, signal
  );
}

export function cancelTuyaIrOperationRequest(token: string, coreId: string, operationId: string, signal?: AbortSignal) {
  return coreIrRequest<import('@ruangkit/contracts').TuyaIrOperation>(
    token, coreId, 'DELETE', `operations/${encodeURIComponent(operationId)}`, undefined, signal
  );
}

export function remediateTuyaIrOperationRequest(token: string, coreId: string, operationId: string, signal?: AbortSignal) {
  return coreIrRequest<import('@ruangkit/contracts').TuyaIrOperation>(
    token, coreId, 'POST', `operations/${encodeURIComponent(operationId)}/remediate`, {}, signal
  );
}

export function getTuyaIrCommandRequest(token: string, coreId: string, commandId: string, signal?: AbortSignal) {
  return coreIrRequest<import('@ruangkit/contracts').TuyaIrCommandResponse>(
    token, coreId, 'GET', `commands/${encodeURIComponent(commandId)}`, undefined, signal
  );
}
export function exportTuyaIrLibraryRequest(
  token: string,
  coreId: string,
  deviceId: string,
  selection?: { remotes?: string[]; commands?: string[] },
  signal?: AbortSignal
) {
  return coreIrRequest<import('@ruangkit/contracts').TuyaIrLibraryDocument>(
    token, coreId, 'POST', 'export', { deviceId, ...(selection ?? {}) }, signal
  );
}

export function previewTuyaIrImportRequest(
  token: string,
  coreId: string,
  deviceId: string,
  libraryBase64: string,
  onConflict: import('@ruangkit/contracts').TuyaIrImportMode = 'reject',
  signal?: AbortSignal
) {
  return coreIrRequest<import('@ruangkit/contracts').TuyaIrImportSummary>(
    token, coreId, 'POST', 'import/preview', { deviceId, libraryBase64, onConflict }, signal
  );
}

export function importTuyaIrLibraryRequest(
  token: string,
  coreId: string,
  deviceId: string,
  libraryBase64: string,
  onConflict: import('@ruangkit/contracts').TuyaIrImportMode = 'reject',
  signal?: AbortSignal
) {
  return coreIrRequest<import('@ruangkit/contracts').TuyaIrImportSummary>(
    token, coreId, 'POST', 'import', { deviceId, libraryBase64, dryRun: false, onConflict }, signal
  );
}

export interface NexusDeviceStartResponse {
  transactionId: string;
  userCode: string;
  verificationUri: string;
  verificationUriComplete?: string;
  expiresAt: string;
  expiresIn: number;
  intervalSeconds: number;
}

export type NexusDevicePollResponse =
  | { status: 'pending'; retryAfterSeconds: number }
  | { status: 'denied' }
  | { status: 'expired' }
  | ({ status: 'complete' } & AuthResponse);

export async function startNexusDeviceRequest(): Promise<NexusDeviceStartResponse> {
  const res = await fetch('/api/auth/device/start', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', traceparent: createTraceparent() },
    body: JSON.stringify({}),
  });
  if (!res.ok) throw new ApiProblemError(await parseProblemResponse(res, 'Failed to start Nexus sign-in.'));
  return (await res.json()) as NexusDeviceStartResponse;
}

export async function pollNexusDeviceRequest(transactionId: string): Promise<NexusDevicePollResponse> {
  const res = await fetch('/api/auth/device/status', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', traceparent: createTraceparent() },
    body: JSON.stringify({ transactionId }),
  });
  if (!res.ok) throw new ApiProblemError(await parseProblemResponse(res, 'Nexus sign-in polling failed.'));
  const data = (await res.json()) as NexusDevicePollResponse;
  if (data.status === 'complete') {
    const okSig = await verifyJwtWithJwks(data.token, data.jwksUri);
    if (!okSig) {
      throw new ApiProblemError({
        type: 'https://ruangkit.io/problems/invalid-jwks-signature',
        title: 'Unauthorized',
        status: 401,
        detail: 'JWT signature could not be verified against JWKS.',
      });
    }
  }
  return data;
}

export async function cancelNexusDeviceRequest(transactionId: string): Promise<void> {
  await fetch('/api/auth/device/cancel', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', traceparent: createTraceparent() },
    body: JSON.stringify({ transactionId }),
  }).catch(() => undefined);
}

export async function fetchWorkspacesRequest(token: string): Promise<{
  workspaces: import('@ruangkit/contracts').WorkspaceSummary[];
  pendingInvitations: import('@ruangkit/contracts').WorkspaceInvitationInfo[];
}> {
  const res = await fetch('/api/workspaces', {
    headers: { Authorization: `Bearer ${token}`, traceparent: createTraceparent() },
  });
  if (!res.ok) throw new ApiProblemError(await parseProblemResponse(res, 'Failed to load workspaces.'));
  return res.json();
}

export async function fetchWorkspaceMembersRequest(token: string, workspaceId: string): Promise<{
  members: import('@ruangkit/contracts').WorkspaceMemberInfo[];
  invitations: import('@ruangkit/contracts').WorkspaceInvitationInfo[];
  role: import('@ruangkit/contracts').WorkspaceAccessRole;
}> {
  const res = await fetch(`/api/workspaces/${encodeURIComponent(workspaceId)}/members`, {
    headers: { Authorization: `Bearer ${token}`, traceparent: createTraceparent() },
  });
  if (!res.ok) throw new ApiProblemError(await parseProblemResponse(res, 'Failed to load workspace members.'));
  return res.json();
}

export async function createWorkspaceInvitationRequest(
  token: string,
  workspaceId: string,
  recipientEmail: string
): Promise<{ invitation: import('@ruangkit/contracts').WorkspaceInvitationInfo; inviteToken: string }> {
  const res = await fetch(`/api/workspaces/${encodeURIComponent(workspaceId)}/invitations`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
      traceparent: createTraceparent(),
    },
    body: JSON.stringify({ recipientEmail }),
  });
  if (!res.ok) throw new ApiProblemError(await parseProblemResponse(res, 'Failed to create invitation.'));
  return res.json();
}

export async function acceptWorkspaceInvitationRequest(token: string, inviteToken: string): Promise<{ workspaceId: string }> {
  const res = await fetch('/api/workspaces/invitations/accept', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
      traceparent: createTraceparent(),
    },
    body: JSON.stringify({ token: inviteToken }),
  });
  if (!res.ok) throw new ApiProblemError(await parseProblemResponse(res, 'Failed to accept invitation.'));
  return res.json();
}

export async function revokeWorkspaceInvitationRequest(
  token: string,
  workspaceId: string,
  invitationId: string
): Promise<void> {
  const res = await fetch(
    `/api/workspaces/${encodeURIComponent(workspaceId)}/invitations/${encodeURIComponent(invitationId)}`,
    {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${token}`, traceparent: createTraceparent() },
    }
  );
  if (!res.ok) throw new ApiProblemError(await parseProblemResponse(res, 'Failed to revoke invitation.'));
}

export async function removeWorkspaceCollaboratorRequest(
  token: string,
  workspaceId: string,
  memberUserId: string
): Promise<void> {
  const res = await fetch(
    `/api/workspaces/${encodeURIComponent(workspaceId)}/members/${encodeURIComponent(memberUserId)}`,
    {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${token}`, traceparent: createTraceparent() },
    }
  );
  if (!res.ok) throw new ApiProblemError(await parseProblemResponse(res, 'Failed to remove collaborator.'));
}

export async function leaveWorkspaceRequest(token: string, workspaceId: string): Promise<void> {
  const res = await fetch(
    `/api/workspaces/${encodeURIComponent(workspaceId)}/members/me`,
    {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${token}`, traceparent: createTraceparent() },
    }
  );
  if (!res.ok) throw new ApiProblemError(await parseProblemResponse(res, 'Failed to leave workspace.'));
}
