import { createTraceparent, nowIso } from '@ruangkit/contracts';
import type { CoreConnectionState } from '@ruangkit/contracts';
import { AppError } from '../../domain/errors.ts';
import type { CoreStateSnapshot } from '../../domain/ports.ts';
import { CoreHttpTransportError, performCoreHttpRequest } from './http.ts';

export const CORE_HEALTH_TICK_MS = 10_000;
export const CORE_HEALTH_INTERVAL_MS = 20_000;
export const CORE_HEALTH_TIMEOUT_MS = 3_000;
export const CORE_MQTT_HEARTBEAT_TTL_MS = 90_000;

export function classifyCoreRequestFailure(
  err: unknown
): { status: CoreConnectionState['status']; error: string } | null {
  if (err instanceof CoreHttpTransportError) {
    return {
      status: 'disconnected',
      error: err.message || 'Core unreachable (timeout or network error).',
    };
  }
  if (err instanceof AppError) {
    if (err.status === 401 || err.status === 403) {
      return {
        status: 'error',
        error: `Core authentication failed (HTTP ${err.status}). Check Bearer token.`,
      };
    }
    if (err.status === 409 && err.slug === 'core-identity-mismatch') {
      return {
        status: 'error',
        error: err.message || 'Core identity mismatch.',
      };
    }
  }
  return null;
}

export function classifyHealthProbeFailure(
  err: unknown
): { status: CoreConnectionState['status']; error: string } {
  const base = classifyCoreRequestFailure(err);
  if (base) return base;
  if (err instanceof AppError && err.status >= 502 && err.status <= 504) {
    return {
      status: 'disconnected',
      error: err.message || `Core gateway error (HTTP ${err.status}).`,
    };
  }
  const detail = err instanceof Error ? err.message : 'Core health probe failed.';
  return {
    status: 'error',
    error: detail,
  };
}

export function isCloudMqttHeartbeatStale(
  lastHeartbeatIso: string | undefined,
  ttlMs = CORE_MQTT_HEARTBEAT_TTL_MS,
  nowMs = Date.now()
): boolean {
  if (!lastHeartbeatIso) return true;
  const parsed = Date.parse(lastHeartbeatIso);
  if (!Number.isFinite(parsed)) return true;
  return nowMs - parsed > ttlMs;
}

export function validateIncomingCoreIdentity(
  establishedKey: string,
  incomingKey: string | undefined,
  requireWhenEstablished = false
): string | null {
  const clean = incomingKey?.trim();
  if (!clean) {
    if (establishedKey && requireWhenEstablished) {
      throw new AppError(
        409,
        'Core Identity Mismatch',
        'Responding Core omitted its registered Core Key.',
        'core-identity-mismatch'
      );
    }
    return null;
  }
  if (establishedKey && clean !== establishedKey) {
    throw new AppError(
      409,
      'Core Identity Mismatch',
      'Responding Core identity does not match registered Core Key.',
      'core-identity-mismatch'
    );
  }
  return establishedKey ? null : clean;
}

export async function runCoreHealthProbe(ctx: {
  httpBaseUrl: string | null;
  token: string | null;
  name: string;
  allowLoopbackForTest: boolean;
  transportMode: 'http' | 'cloud-mqtt' | 'hybrid';
  status: CoreConnectionState;
  lastVerifiedAtMs: number;
  intervalMs: number;
  timeoutMs: number;
  mqttTtlMs: number;
  isCurrentGen: () => boolean;
  isHybridMqttHealthy?: () => boolean;
  onSuccess: (data: CoreStateSnapshot, latencyMs: number) => void;
  onStatusChange: (patch: Partial<CoreConnectionState>) => void;
}): Promise<void> {
  if (!ctx.httpBaseUrl || !ctx.token) {
    if (
      ctx.transportMode === 'cloud-mqtt' &&
      ctx.status.status === 'connected' &&
      isCloudMqttHeartbeatStale(ctx.status.lastHeartbeatIso, ctx.mqttTtlMs)
    ) {
      ctx.onStatusChange({
        status: 'disconnected',
        error: 'Core Cloud MQTT heartbeat timed out.',
      });
    }
    return;
  }

  if (
    ctx.status.status === 'connected' &&
    ctx.lastVerifiedAtMs > 0 &&
    Date.now() - ctx.lastVerifiedAtMs < ctx.intervalMs
  ) {
    return;
  }

  try {
    const { data, latencyMs } = await performCoreHttpRequest<CoreStateSnapshot>({
      baseUrl: ctx.httpBaseUrl,
      token: ctx.token,
      name: ctx.name,
      allowLoopbackForTest: ctx.allowLoopbackForTest,
      method: 'GET',
      path: '/api/v1/state',
      traceparent: createTraceparent(),
      timeoutMs: ctx.timeoutMs,
    });
    if (!ctx.isCurrentGen()) return;
    if (!data || typeof data !== 'object' || typeof data.version !== 'string') {
      throw new AppError(502, 'Invalid Core Response', 'Core health response is invalid.', 'invalid-core-response');
    }
    ctx.onSuccess(data, latencyMs);
  } catch (err) {
    if (!ctx.isCurrentGen()) return;
    const failure = classifyHealthProbeFailure(err);
    if (failure.status === 'disconnected' && ctx.isHybridMqttHealthy?.()) {
      return;
    }
    if (ctx.status.status !== failure.status || ctx.status.error !== failure.error) {
      ctx.onStatusChange({ ...failure, lastHeartbeatIso: ctx.status.lastHeartbeatIso || nowIso() });
    }
  }
}
