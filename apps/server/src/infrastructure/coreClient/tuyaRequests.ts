import { AppError } from '../../domain/errors.ts';
import type { CoreCommandSubmission } from '@ruangkit/contracts';

export type CoreRequestFn = (
  method: string,
  path: string,
  traceparent: string,
  body?: unknown,
  timeoutMs?: number
) => Promise<{ data: unknown; latencyMs: number; status: number }>;

function requireHttp(httpAvailable: boolean, detail: string): void {
  if (!httpAvailable) {
    throw new AppError(400, 'Core HTTP Required', detail, 'core-unconfigured');
  }
}

export async function sendCanonicalDeviceCommand(
  request: CoreRequestFn,
  httpAvailable: boolean,
  canonicalDeviceId: string,
  capabilityId: string,
  value: unknown,
  traceparent: string
): Promise<CoreCommandSubmission> {
  requireHttp(httpAvailable, 'Canonical device commands require direct Core HTTP transport.');
  const requestId = `devcmd_${crypto.randomUUID().replace(/-/g, '')}`;
  const { data } = await request(
    'POST',
    `/api/v1/devices/${encodeURIComponent(canonicalDeviceId)}/command`,
    traceparent,
    { requestId, capability: capabilityId, value },
    15_000
  );
  const command = data && typeof data === 'object' && !Array.isArray(data)
    ? data as CoreCommandSubmission
    : {};
  return { ...command, requestId: command.requestId ?? requestId };
}

export async function tuyaIrHttpRequest<T>(
  request: CoreRequestFn,
  httpAvailable: boolean,
  method: 'GET' | 'POST' | 'PATCH' | 'DELETE',
  path: string,
  body: unknown,
  traceparent: string
): Promise<{ status: number; data: T; latencyMs: number }> {
  requireHttp(httpAvailable, 'Tuya Local IR management requires direct Core HTTP transport.');
  const result = await request(
    method,
    path,
    traceparent,
    method === 'GET' || method === 'DELETE' ? undefined : body,
    20_000
  );
  return { status: result.status, data: result.data as T, latencyMs: result.latencyMs };
}

export async function tuyaCloudHttpRequest<T>(
  request: CoreRequestFn,
  httpAvailable: boolean,
  method: 'GET' | 'POST',
  path: string,
  body: unknown,
  traceparent: string
): Promise<{ status: number; data: T }> {
  requireHttp(httpAvailable, 'Tuya Cloud management requires direct Core HTTP transport.');
  const result = await request(
    method,
    path,
    traceparent,
    method === 'GET' ? undefined : body,
    30_000
  );
  return { status: result.status, data: result.data as T };
}

export async function refreshTuyaCloudDeviceRequest(
  request: CoreRequestFn,
  httpAvailable: boolean,
  canonicalDeviceId: string,
  options: { force?: boolean },
  traceparent: string
): Promise<unknown> {
  const result = await tuyaCloudHttpRequest<unknown>(
    request,
    httpAvailable,
    'POST',
    `/api/v1/tuya/cloud/devices/${encodeURIComponent(canonicalDeviceId)}/refresh`,
    { force: options.force === true },
    traceparent
  );
  return result.data;
}

export async function verifyTuyaCloudRequest(
  request: CoreRequestFn,
  httpAvailable: boolean,
  options: { force?: boolean },
  traceparent: string
): Promise<unknown> {
  const result = await tuyaCloudHttpRequest<unknown>(
    request,
    httpAvailable,
    'POST',
    '/api/v1/tuya/cloud/verify',
    { force: options.force === true },
    traceparent
  );
  return result.data;
}
