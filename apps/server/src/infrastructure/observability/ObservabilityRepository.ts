import {
  OBSERVABILITY_RETENTION_DAYS,
  OBSERVABILITY_RETENTION_MS,
  type ObservabilityErrorCause,
  type ObservabilityLogEvent,
  type ObservabilityLogsQuery,
  type ObservabilityLogsResponse,
  type ObservabilityMetadata,
  type ObservabilityScope,
  type ObservabilitySeverity,
  type ObservabilitySource,
  type ObservabilitySpan,
  type ObservabilitySpanKind,
  type ObservabilitySpanStatus,
  type ObservabilitySummaryResponse,
  type ObservabilityTraceDetailResponse,
  type ObservabilityTracesResponse,
  type ObservabilityTraceSummary,
} from '@ruangkit/contracts';
import type { PostgresDatabase } from '../PostgresDatabase.ts';

export interface ObservabilityLogRecord extends ObservabilityLogEvent {
  dedupeKey?: string;
}

export interface ObservabilityAccessScope {
  userId: string;
  workspaceId: string;
}

export interface ObservabilityStorageCaps {
  maxGlobalLogs: number;
  maxWorkspaceLogs: number;
  maxGlobalSpans: number;
  maxWorkspaceSpans: number;
}

const DEFAULT_PAGE_LIMIT = 50;
const MAX_PAGE_LIMIT = 200;
const MAX_TRACE_SPANS = 500;
const MAX_TRACE_LOGS = 500;

function escapeLikePattern(raw: string): string {
  return raw.replace(/[\\%_]/g, (ch) => `\\${ch}`);
}

function encodeCursor(ts: string, id: string): string {
  return Buffer.from(JSON.stringify({ ts, id }), 'utf8').toString('base64url');
}

function decodeCursor(cursor?: string): { ts: string; id: string } | null {
  if (!cursor) return null;
  try {
    const parsed = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')) as {
      ts?: unknown;
      id?: unknown;
    };
    if (typeof parsed.ts === 'string' && typeof parsed.id === 'string') {
      const d = new Date(parsed.ts);
      if (!Number.isNaN(d.getTime()) && parsed.id.length > 0 && parsed.id.length <= 128) {
        return { ts: d.toISOString(), id: parsed.id };
      }
    }
  } catch {
    return null;
  }
  return null;
}

function clampWindow(
  fromRaw?: string,
  toRaw?: string
): { fromIso: string; toIso: string; cutoffIso: string; clamped: boolean } {
  const now = Date.now();
  const cutoffMs = now - OBSERVABILITY_RETENTION_MS;
  const cutoffIso = new Date(cutoffMs).toISOString();

  let toMs = toRaw ? Date.parse(toRaw) : now;
  if (!Number.isFinite(toMs) || toMs > now) toMs = now;
  if (toMs < cutoffMs) toMs = cutoffMs;

  let fromMs = fromRaw ? Date.parse(fromRaw) : now - 24 * 60 * 60 * 1000;
  let clamped = false;
  if (!Number.isFinite(fromMs)) {
    fromMs = now - 24 * 60 * 60 * 1000;
  }
  if (fromMs < cutoffMs) {
    fromMs = cutoffMs;
    clamped = true;
  }
  if (fromMs > toMs) {
    fromMs = toMs;
  }

  return {
    fromIso: new Date(fromMs).toISOString(),
    toIso: new Date(toMs).toISOString(),
    cutoffIso,
    clamped,
  };
}

function toIso(value: Date | string): string {
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}

export class ObservabilityRepository {
  constructor(private readonly db: PostgresDatabase) {}

  async insertLogBatch(events: ObservabilityLogRecord[]): Promise<void> {
    if (events.length === 0) return;
    const cols = 26;
    const values: unknown[] = [];
    const placeholders: string[] = [];

    for (let i = 0; i < events.length; i++) {
      const e = events[i];
      const base = i * cols;
      placeholders.push(
        `($${base + 1}, $${base + 2}, $${base + 3}, $${base + 4}, $${base + 5}, $${base + 6}, $${base + 7}, $${base + 8}, $${base + 9}::jsonb, $${base + 10}, $${base + 11}, $${base + 12}, $${base + 13}, $${base + 14}, $${base + 15}, $${base + 16}, $${base + 17}, $${base + 18}, $${base + 19}, $${base + 20}, $${base + 21}, $${base + 22}, $${base + 23}, $${base + 24}::jsonb, $${base + 25}, $${base + 26})`
      );
      values.push(
        e.occurredAt,
        e.ingestedAt ?? e.occurredAt,
        e.eventId,
        e.severity,
        e.source,
        e.eventName,
        e.message,
        e.errorType ?? null,
        e.causeChain && e.causeChain.length > 0 ? JSON.stringify(e.causeChain) : null,
        e.stack ?? null,
        e.traceId ?? null,
        e.spanId ?? null,
        e.parentSpanId ?? null,
        e.traceparent ?? null,
        e.requestId ?? null,
        e.workspaceId ?? null,
        e.actorUserId ?? null,
        e.scope,
        e.method ?? null,
        e.routeTemplate ?? null,
        e.status ?? null,
        e.durationMs ?? null,
        e.coreId ?? null,
        e.metadata ? JSON.stringify(e.metadata) : null,
        e.originLabel ?? 'app',
        e.dedupeKey ?? null
      );
    }

    // Wait: count columns carefully: 26 placeholders above!
    await this.db.query(
      `INSERT INTO observability_logs (
        occurred_at, ingested_at, event_id, severity, source, event_name, message,
        error_type, cause_chain, stack, trace_id, span_id, parent_span_id, traceparent,
        request_id, workspace_id, actor_user_id, scope, method, route_template,
        status, duration_ms, core_id, metadata, origin_label, dedupe_key
      ) VALUES ${placeholders.join(', ')}
      ON CONFLICT DO NOTHING`,
      values
    );
  }

  async insertSpanBatch(spans: ObservabilitySpan[]): Promise<void> {
    if (spans.length === 0) return;
    const cols = 18;
    const values: unknown[] = [];
    const placeholders: string[] = [];

    for (let i = 0; i < spans.length; i++) {
      const s = spans[i];
      const base = i * cols;
      placeholders.push(
        `($${base + 1}, $${base + 2}, $${base + 3}, $${base + 4}, $${base + 5}, $${base + 6}, $${base + 7}, $${base + 8}, $${base + 9}, $${base + 10}, $${base + 11}, $${base + 12}, $${base + 13}, $${base + 14}, $${base + 15}, $${base + 16}, $${base + 17}::jsonb, $${base + 18})`
      );
      values.push(
        s.startedAt,
        s.endedAt,
        s.spanId,
        s.parentSpanId ?? null,
        s.traceId,
        s.traceparent ?? null,
        s.workspaceId ?? null,
        s.actorUserId ?? null,
        s.scope,
        s.kind,
        s.name,
        s.status,
        s.statusCode ?? null,
        Math.max(0, Math.round(s.durationMs)),
        s.errorType ?? null,
        s.errorMessage ?? null,
        s.attributes ? JSON.stringify(s.attributes) : null,
        Boolean(s.isRemoteObserved)
      );
    }

    await this.db.query(
      `INSERT INTO observability_spans (
        started_at, ended_at, span_id, parent_span_id, trace_id, traceparent,
        workspace_id, actor_user_id, scope, kind, name, status, status_code,
        duration_ms, error_type, error_message, attributes, is_remote_observed
      ) VALUES ${placeholders.join(', ')}
      ON CONFLICT DO NOTHING`,
      values
    );
  }

  async enforceStorageCaps(
    caps: ObservabilityStorageCaps,
    workspaceIds: string[]
  ): Promise<{ deletedLogs: number; deletedSpans: number }> {
    let deletedLogs = 0;
    let deletedSpans = 0;

    for (const wsId of workspaceIds) {
      if (!wsId) continue;
      const wsLogRes = await this.db.query(
        `WITH excess AS (
           SELECT occurred_at, event_id FROM observability_logs
           WHERE workspace_id = $1
           ORDER BY occurred_at DESC, event_id DESC
           OFFSET $2 LIMIT 500
         )
         DELETE FROM observability_logs l
         USING excess e
         WHERE l.occurred_at = e.occurred_at AND l.event_id = e.event_id`,
        [wsId, caps.maxWorkspaceLogs]
      );
      deletedLogs += wsLogRes.rowCount ?? 0;

      const wsSpanRes = await this.db.query(
        `WITH excess AS (
           SELECT started_at, span_id FROM observability_spans
           WHERE workspace_id = $1
           ORDER BY started_at DESC, span_id DESC
           OFFSET $2 LIMIT 500
         )
         DELETE FROM observability_spans s
         USING excess e
         WHERE s.started_at = e.started_at AND s.span_id = e.span_id`,
        [wsId, caps.maxWorkspaceSpans]
      );
      deletedSpans += wsSpanRes.rowCount ?? 0;
    }

    const globalLogRes = await this.db.query(
      `WITH excess AS (
         SELECT occurred_at, event_id FROM observability_logs
         ORDER BY occurred_at DESC, event_id DESC
         OFFSET $1 LIMIT 500
       )
       DELETE FROM observability_logs l
       USING excess e
       WHERE l.occurred_at = e.occurred_at AND l.event_id = e.event_id`,
      [caps.maxGlobalLogs]
    );
    deletedLogs += globalLogRes.rowCount ?? 0;

    const globalSpanRes = await this.db.query(
      `WITH excess AS (
         SELECT started_at, span_id FROM observability_spans
         ORDER BY started_at DESC, span_id DESC
         OFFSET $1 LIMIT 500
       )
       DELETE FROM observability_spans s
       USING excess e
       WHERE s.started_at = e.started_at AND s.span_id = e.span_id`,
      [caps.maxGlobalSpans]
    );
    deletedSpans += globalSpanRes.rowCount ?? 0;

    return { deletedLogs, deletedSpans };
  }

  async queryLogs(
    access: ObservabilityAccessScope,
    query: ObservabilityLogsQuery = {}
  ): Promise<ObservabilityLogsResponse> {
    const { fromIso, toIso: toWindowIso, cutoffIso, clamped } = clampWindow(query.from, query.to);
    const limit = Math.min(MAX_PAGE_LIMIT, Math.max(1, query.limit ?? DEFAULT_PAGE_LIMIT));
    const cursor = decodeCursor(query.cursor);

    const conditions: string[] = [
      `occurred_at >= $1`,
      `occurred_at <= $2`,
      `occurred_at >= $3`,
      `((scope = 'workspace' AND workspace_id = $4) OR (scope = 'actor' AND actor_user_id = $5 AND (workspace_id IS NULL OR workspace_id = $4)))`,
    ];
    const params: unknown[] = [cutoffIso, toWindowIso, fromIso, access.workspaceId, access.userId];

    if (query.severity && query.severity.length > 0) {
      params.push(query.severity);
      conditions.push(`severity = ANY($${params.length}::text[])`);
    }
    if (query.source && query.source.length > 0) {
      params.push(query.source);
      conditions.push(`source = ANY($${params.length}::text[])`);
    }
    if (query.traceId && /^[0-9a-f]{8,32}$/i.test(query.traceId.trim())) {
      const cleanTrace = query.traceId.trim().toLowerCase();
      params.push(`${cleanTrace}%`);
      conditions.push(`LOWER(trace_id) LIKE $${params.length}`);
    }
    if (query.search && query.search.trim().length > 0) {
      const escaped = `%${escapeLikePattern(query.search.trim().slice(0, 120))}%`;
      params.push(escaped);
      const idx = params.length;
      conditions.push(
        `(message ILIKE $${idx} ESCAPE '\\' OR event_name ILIKE $${idx} ESCAPE '\\' OR COALESCE(error_type, '') ILIKE $${idx} ESCAPE '\\' OR COALESCE(route_template, '') ILIKE $${idx} ESCAPE '\\')`
      );
    }
    if (cursor) {
      params.push(cursor.ts, cursor.id);
      conditions.push(
        `(occurred_at, event_id) < ($${params.length - 1}::timestamptz, $${params.length})`
      );
    }

    params.push(limit + 1);
    const res = await this.db.query<{
      occurred_at: Date | string;
      ingested_at: Date | string;
      event_id: string;
      severity: ObservabilitySeverity;
      source: ObservabilitySource;
      event_name: string;
      message: string;
      error_type: string | null;
      cause_chain: ObservabilityErrorCause[] | null;
      stack: string | null;
      trace_id: string | null;
      span_id: string | null;
      parent_span_id: string | null;
      traceparent: string | null;
      request_id: string | null;
      workspace_id: string | null;
      actor_user_id: string | null;
      scope: ObservabilityScope;
      method: string | null;
      route_template: string | null;
      status: number | null;
      duration_ms: number | null;
      core_id: string | null;
      metadata: ObservabilityMetadata | null;
      origin_label: 'app' | 'core_event' | 'browser_untrusted';
    }>(
      `SELECT occurred_at, ingested_at, event_id, severity, source, event_name, message,
              error_type, cause_chain, stack, trace_id, span_id, parent_span_id, traceparent,
              request_id, workspace_id, actor_user_id, scope, method, route_template,
              status, duration_ms, core_id, metadata, origin_label
       FROM observability_logs
       WHERE ${conditions.join(' AND ')}
       ORDER BY occurred_at DESC, event_id DESC
       LIMIT $${params.length}`,
      params
    );

    const hasMore = res.rows.length > limit;
    const rows = hasMore ? res.rows.slice(0, limit) : res.rows;
    const items: ObservabilityLogEvent[] = rows.map((row) => ({
      eventId: row.event_id,
      occurredAt: toIso(row.occurred_at),
      ingestedAt: toIso(row.ingested_at),
      severity: row.severity,
      source: row.source,
      eventName: row.event_name,
      message: row.message,
      ...(row.error_type ? { errorType: row.error_type } : {}),
      ...(row.cause_chain ? { causeChain: row.cause_chain } : {}),
      ...(row.stack ? { stack: row.stack } : {}),
      ...(row.trace_id ? { traceId: row.trace_id } : {}),
      ...(row.span_id ? { spanId: row.span_id } : {}),
      ...(row.parent_span_id ? { parentSpanId: row.parent_span_id } : {}),
      ...(row.traceparent ? { traceparent: row.traceparent } : {}),
      ...(row.request_id ? { requestId: row.request_id } : {}),
      ...(row.workspace_id ? { workspaceId: row.workspace_id } : {}),
      ...(row.actor_user_id ? { actorUserId: row.actor_user_id } : {}),
      scope: row.scope,
      ...(row.method ? { method: row.method } : {}),
      ...(row.route_template ? { routeTemplate: row.route_template } : {}),
      ...(row.status !== null ? { status: row.status } : {}),
      ...(row.duration_ms !== null ? { durationMs: row.duration_ms } : {}),
      ...(row.core_id ? { coreId: row.core_id } : {}),
      ...(row.metadata ? { metadata: row.metadata } : {}),
      originLabel: row.origin_label,
    }));

    const last = items[items.length - 1];
    return {
      items,
      nextCursor: hasMore && last ? encodeCursor(last.occurredAt, last.eventId) : null,
      retentionDays: OBSERVABILITY_RETENTION_DAYS,
      retentionCutoffAt: cutoffIso,
      clampedToRetention: clamped,
      sampled: false,
    };
  }

  async queryTraces(
    access: ObservabilityAccessScope,
    query: { from?: string; to?: string; status?: 'ok' | 'error'; search?: string; cursor?: string; limit?: number } = {}
  ): Promise<ObservabilityTracesResponse> {
    const { fromIso, toIso: toWindowIso, cutoffIso, clamped } = clampWindow(query.from, query.to);
    const limit = Math.min(100, Math.max(1, query.limit ?? 30));
    const cursor = decodeCursor(query.cursor);

    const conditions: string[] = [
      `started_at >= $1`,
      `started_at <= $2`,
      `started_at >= $3`,
      `((scope = 'workspace' AND workspace_id = $4) OR (scope = 'actor' AND actor_user_id = $5 AND (workspace_id IS NULL OR workspace_id = $4)))`,
    ];
    const params: unknown[] = [cutoffIso, toWindowIso, fromIso, access.workspaceId, access.userId];

    if (query.status === 'ok' || query.status === 'error') {
      params.push(query.status);
      conditions.push(`status = $${params.length}`);
    }
    if (query.search && query.search.trim().length > 0) {
      const escaped = `%${escapeLikePattern(query.search.trim().slice(0, 120))}%`;
      params.push(escaped);
      const idx = params.length;
      conditions.push(`(name ILIKE $${idx} ESCAPE '\\' OR trace_id ILIKE $${idx} ESCAPE '\\')`);
    }
    if (cursor) {
      params.push(cursor.ts, cursor.id);
      conditions.push(`(started_at, trace_id) < ($${params.length - 1}::timestamptz, $${params.length})`);
    }

    params.push(limit + 1);
    const res = await this.db.query<{
      trace_id: string;
      root_name: string;
      root_kind: ObservabilitySpanKind;
      started_at: Date | string;
      duration_ms: number;
      status: ObservabilitySpanStatus;
      status_code: number | null;
      span_count: string;
    }>(
      `WITH grouped AS (
         SELECT
           trace_id,
           MIN(started_at) AS started_at,
           MAX(duration_ms) AS duration_ms,
           COUNT(*)::text AS span_count,
           BOOL_OR(status = 'error') AS has_error,
           (ARRAY_AGG(name ORDER BY (parent_span_id IS NOT NULL) ASC, started_at ASC))[1] AS root_name,
           (ARRAY_AGG(kind ORDER BY (parent_span_id IS NOT NULL) ASC, started_at ASC))[1] AS root_kind,
           (ARRAY_AGG(status_code ORDER BY (parent_span_id IS NOT NULL) ASC, started_at ASC))[1] AS status_code
         FROM observability_spans
         WHERE ${conditions.join(' AND ')}
         GROUP BY trace_id
       )
       SELECT trace_id, root_name, root_kind, started_at, duration_ms,
              CASE WHEN has_error THEN 'error' ELSE 'ok' END AS status,
              status_code, span_count
       FROM grouped
       ORDER BY started_at DESC, trace_id DESC
       LIMIT $${params.length}`,
      params
    );

    const hasMore = res.rows.length > limit;
    const rows = hasMore ? res.rows.slice(0, limit) : res.rows;
    const items: ObservabilityTraceSummary[] = rows.map((row) => ({
      traceId: row.trace_id,
      rootSpanName: row.root_name,
      rootKind: row.root_kind,
      startedAt: toIso(row.started_at),
      durationMs: row.duration_ms,
      status: row.status,
      ...(row.status_code !== null ? { statusCode: row.status_code } : {}),
      spanCount: Number(row.span_count),
      errorLogCount: row.status === 'error' ? 1 : 0,
      hasCoreEvents: false,
      isSampled: false,
    }));

    const last = items[items.length - 1];
    return {
      items,
      nextCursor: hasMore && last ? encodeCursor(last.startedAt, last.traceId) : null,
      retentionDays: OBSERVABILITY_RETENTION_DAYS,
      retentionCutoffAt: cutoffIso,
      clampedToRetention: clamped,
      sampled: false,
    };
  }

  async getTraceDetail(
    access: ObservabilityAccessScope,
    traceIdInput: string,
    coreDiagnosticsAvailable = false
  ): Promise<ObservabilityTraceDetailResponse | null> {
    const clean = traceIdInput.trim().toLowerCase();
    if (!/^[0-9a-f]{8,32}$/.test(clean)) return null;
    const cutoffIso = new Date(Date.now() - OBSERVABILITY_RETENTION_MS).toISOString();
    const pattern = `${clean}%`;

    const spansRes = await this.db.query<{
      started_at: Date | string;
      ended_at: Date | string;
      span_id: string;
      parent_span_id: string | null;
      trace_id: string;
      traceparent: string | null;
      workspace_id: string | null;
      actor_user_id: string | null;
      scope: ObservabilityScope;
      kind: ObservabilitySpanKind;
      name: string;
      status: ObservabilitySpanStatus;
      status_code: number | null;
      duration_ms: number;
      error_type: string | null;
      error_message: string | null;
      attributes: ObservabilityMetadata | null;
      is_remote_observed: boolean;
    }>(
      `SELECT started_at, ended_at, span_id, parent_span_id, trace_id, traceparent,
              workspace_id, actor_user_id, scope, kind, name, status, status_code,
              duration_ms, error_type, error_message, attributes, is_remote_observed
       FROM observability_spans
       WHERE started_at >= $1
         AND LOWER(trace_id) LIKE $2
         AND ((scope = 'workspace' AND workspace_id = $3) OR (scope = 'actor' AND actor_user_id = $4 AND (workspace_id IS NULL OR workspace_id = $3)))
       ORDER BY started_at ASC
       LIMIT $5`,
      [cutoffIso, pattern, access.workspaceId, access.userId, MAX_TRACE_SPANS]
    );

    const logsRes = await this.queryLogs(access, {
      from: cutoffIso,
      traceId: clean,
      limit: MAX_TRACE_LOGS,
    });

    if (spansRes.rows.length === 0 && logsRes.items.length === 0) {
      return null;
    }

    const spans: ObservabilitySpan[] = spansRes.rows.map((row) => ({
      spanId: row.span_id,
      ...(row.parent_span_id ? { parentSpanId: row.parent_span_id } : {}),
      traceId: row.trace_id,
      ...(row.traceparent ? { traceparent: row.traceparent } : {}),
      ...(row.workspace_id ? { workspaceId: row.workspace_id } : {}),
      ...(row.actor_user_id ? { actorUserId: row.actor_user_id } : {}),
      scope: row.scope,
      kind: row.kind,
      name: row.name,
      status: row.status,
      ...(row.status_code !== null ? { statusCode: row.status_code } : {}),
      startedAt: toIso(row.started_at),
      endedAt: toIso(row.ended_at),
      durationMs: row.duration_ms,
      ...(row.error_type ? { errorType: row.error_type } : {}),
      ...(row.error_message ? { errorMessage: row.error_message } : {}),
      ...(row.attributes ? { attributes: row.attributes } : {}),
      isRemoteObserved: row.is_remote_observed,
    }));

    const resolvedTraceId = spans[0]?.traceId || logsRes.items[0]?.traceId || clean;
    const incompleteReasons: string[] = [];
    if (spans.length === 0) {
      incompleteReasons.push('No measured spans recorded for this trace (log-only correlation).');
    }
    if (spans.some((s) => s.kind === 'core_http') && !logsRes.items.some((l) => l.source === 'core')) {
      incompleteReasons.push('Upstream Core HTTP latency is App-observed; no remote Core spans or correlated Core log events.');
    }

    return {
      traceId: resolvedTraceId,
      spans,
      logs: logsRes.items,
      retentionDays: OBSERVABILITY_RETENTION_DAYS,
      retentionCutoffAt: cutoffIso,
      incomplete: incompleteReasons.length > 0,
      incompleteReasons,
      coreDiagnosticsAvailable,
    };
  }

  async getSummary(
    access: ObservabilityAccessScope,
    windowHours = 24,
    queueStats: {
      sampled: boolean;
      sampleRate: number;
      droppedLogs: number;
      droppedSpans: number;
      queueDepth: number;
      maxQueueDepth: number;
    } = {
      sampled: false,
      sampleRate: 1,
      droppedLogs: 0,
      droppedSpans: 0,
      queueDepth: 0,
      maxQueueDepth: 2000,
    }
  ): Promise<ObservabilitySummaryResponse> {
    const safeHours = Math.min(OBSERVABILITY_RETENTION_DAYS * 24, Math.max(1, Math.round(windowHours)));
    const cutoffIso = new Date(Date.now() - OBSERVABILITY_RETENTION_MS).toISOString();
    const fromIso = new Date(Math.max(Date.now() - safeHours * 60 * 60 * 1000, Date.now() - OBSERVABILITY_RETENTION_MS)).toISOString();

    const logStats = await this.db.query<{
      total: string;
      errors: string;
      warns: string;
    }>(
      `SELECT
         COUNT(*)::text AS total,
         COUNT(*) FILTER (WHERE severity IN ('error', 'fatal'))::text AS errors,
         COUNT(*) FILTER (WHERE severity = 'warn')::text AS warns
       FROM observability_logs
       WHERE occurred_at >= $1 AND occurred_at >= $2
         AND ((scope = 'workspace' AND workspace_id = $3) OR (scope = 'actor' AND actor_user_id = $4 AND (workspace_id IS NULL OR workspace_id = $3)))`,
      [cutoffIso, fromIso, access.workspaceId, access.userId]
    );

    const spanStats = await this.db.query<{
      total: string;
      errors: string;
      p95: number | null;
    }>(
      `SELECT
         COUNT(*)::text AS total,
         COUNT(*) FILTER (WHERE status = 'error')::text AS errors,
         PERCENTILE_CONT(0.95) WITHIN GROUP (ORDER BY duration_ms)::double precision AS p95
       FROM observability_spans
       WHERE started_at >= $1 AND started_at >= $2
         AND ((scope = 'workspace' AND workspace_id = $3) OR (scope = 'actor' AND actor_user_id = $4 AND (workspace_id IS NULL OR workspace_id = $3)))`,
      [cutoffIso, fromIso, access.workspaceId, access.userId]
    );

    const lr = logStats.rows[0];
    const sr = spanStats.rows[0];
    return {
      windowHours: safeHours,
      retentionDays: OBSERVABILITY_RETENTION_DAYS,
      retentionCutoffAt: cutoffIso,
      totalLogs: Number(lr?.total ?? 0),
      errorLogs: Number(lr?.errors ?? 0),
      warnLogs: Number(lr?.warns ?? 0),
      totalSpans: Number(sr?.total ?? 0),
      errorSpans: Number(sr?.errors ?? 0),
      p95DurationMs: sr?.p95 !== null && sr?.p95 !== undefined ? Math.round(sr.p95) : null,
      ...queueStats,
    };
  }
}
