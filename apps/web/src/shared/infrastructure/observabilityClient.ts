import type {
  ClientErrorReportRequest,
  ObservabilityLogsQuery,
  ObservabilityLogsResponse,
  ObservabilitySummaryResponse,
  ObservabilityTraceDetailResponse,
  ObservabilityTracesResponse,
} from '@ruangkit/contracts';

function buildHeaders(token: string, workspaceId: string, json = false): HeadersInit {
  return {
    Authorization: `Bearer ${token}`,
    'x-workspace-id': workspaceId,
    ...(json ? { 'Content-Type': 'application/json' } : {}),
  };
}

async function parseJsonOrThrow<T>(res: Response): Promise<T> {
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const detail = (data as { detail?: string; title?: string }).detail ||
      (data as { title?: string }).title ||
      `Request failed (${res.status})`;
    throw new Error(detail);
  }
  return data as T;
}

export async function fetchObservabilitySummary(
  token: string,
  workspaceId: string,
  windowHours = 24,
  signal?: AbortSignal
): Promise<ObservabilitySummaryResponse> {
  const res = await fetch(`/api/observability/summary?windowHours=${encodeURIComponent(String(windowHours))}`, {
    headers: buildHeaders(token, workspaceId),
    signal,
  });
  return parseJsonOrThrow<ObservabilitySummaryResponse>(res);
}

export async function fetchObservabilityLogs(
  token: string,
  workspaceId: string,
  query: ObservabilityLogsQuery = {},
  signal?: AbortSignal
): Promise<ObservabilityLogsResponse> {
  const params = new URLSearchParams();
  if (query.from) params.set('from', query.from);
  if (query.to) params.set('to', query.to);
  if (query.severity?.length) params.set('severity', query.severity.join(','));
  if (query.source?.length) params.set('source', query.source.join(','));
  if (query.search) params.set('search', query.search);
  if (query.traceId) params.set('traceId', query.traceId);
  if (query.cursor) params.set('cursor', query.cursor);
  if (query.limit) params.set('limit', String(query.limit));

  const res = await fetch(`/api/observability/logs?${params.toString()}`, {
    headers: buildHeaders(token, workspaceId),
    signal,
  });
  return parseJsonOrThrow<ObservabilityLogsResponse>(res);
}

export async function fetchObservabilityTraces(
  token: string,
  workspaceId: string,
  query: { from?: string; to?: string; status?: 'ok' | 'error'; search?: string; cursor?: string; limit?: number } = {},
  signal?: AbortSignal
): Promise<ObservabilityTracesResponse> {
  const params = new URLSearchParams();
  if (query.from) params.set('from', query.from);
  if (query.to) params.set('to', query.to);
  if (query.status) params.set('status', query.status);
  if (query.search) params.set('search', query.search);
  if (query.cursor) params.set('cursor', query.cursor);
  if (query.limit) params.set('limit', String(query.limit));

  const res = await fetch(`/api/observability/traces?${params.toString()}`, {
    headers: buildHeaders(token, workspaceId),
    signal,
  });
  return parseJsonOrThrow<ObservabilityTracesResponse>(res);
}

export async function fetchObservabilityTraceDetail(
  token: string,
  workspaceId: string,
  traceId: string,
  signal?: AbortSignal
): Promise<ObservabilityTraceDetailResponse> {
  const res = await fetch(`/api/observability/traces/${encodeURIComponent(traceId)}`, {
    headers: buildHeaders(token, workspaceId),
    signal,
  });
  return parseJsonOrThrow<ObservabilityTraceDetailResponse>(res);
}

export async function fetchCoreLogsOnDemand(
  token: string,
  workspaceId: string,
  coreId: string,
  limit = 50
): Promise<{
  available: boolean;
  fetched: number;
  queued: number;
  excluded: number;
  persisted: number;
  deduplicated: number;
  reason?: string;
}> {
  const res = await fetch('/api/observability/core-logs', {
    method: 'POST',
    headers: buildHeaders(token, workspaceId, true),
    body: JSON.stringify({ coreId, limit }),
  });
  return parseJsonOrThrow<{
    available: boolean;
    fetched: number;
    queued: number;
    excluded: number;
    persisted: number;
    deduplicated: number;
    reason?: string;
  }>(res);
}

export async function exportObservabilityLogs(
  token: string,
  workspaceId: string,
  query: ObservabilityLogsQuery = {}
): Promise<unknown> {
  const params = new URLSearchParams();
  if (query.from) params.set('from', query.from);
  if (query.to) params.set('to', query.to);
  if (query.severity?.length) params.set('severity', query.severity.join(','));
  if (query.source?.length) params.set('source', query.source.join(','));
  if (query.search) params.set('search', query.search);
  if (query.traceId) params.set('traceId', query.traceId);

  const res = await fetch(`/api/observability/export?${params.toString()}`, {
    headers: buildHeaders(token, workspaceId),
  });
  return parseJsonOrThrow<unknown>(res);
}

export async function reportClientError(
  token: string,
  workspaceId: string,
  body: ClientErrorReportRequest
): Promise<void> {
  await fetch('/api/observability/client-errors', {
    method: 'POST',
    headers: buildHeaders(token, workspaceId, true),
    body: JSON.stringify(body),
  }).catch(() => {});
}
