import crypto from 'node:crypto';
import {
  OBSERVABILITY_RETENTION_MS,
  extractFullTraceId,
  extractSpanId,
  isValidTraceparent,
  nowIso,
  type CoreLogEntry,
  type ObservabilityLogEvent,
  type ObservabilityScope,
  type ObservabilitySeverity,
  type ObservabilitySource,
  type ObservabilitySpan,
  type ObservabilitySpanKind,
} from '@ruangkit/contracts';
import {
  getTraceContext,
  resolveTraceScope,
  runWithTraceContext,
  setGlobalSpanRecorder,
} from './ObservabilityContext.ts';
import type {
  ObservabilityLogRecord,
  ObservabilityRepository,
  ObservabilityStorageCaps,
} from './ObservabilityRepository.ts';
import {
  extractErrorDetails,
  sanitizeDiagnosticText,
  sanitizeMetadata,
  toRouteTemplate,
} from './redaction.ts';

export interface ObservabilityServiceOptions {
  repo?: ObservabilityRepository;
  maxQueueSize?: number;
  batchSize?: number;
  flushIntervalMs?: number;
  sampleRate?: number;
  caps?: ObservabilityStorageCaps;
  onPersistedEvent?: (event: ObservabilityLogEvent) => void;
}

export interface LogEventInput {
  severity: ObservabilitySeverity;
  source: ObservabilitySource;
  eventName: string;
  message: string;
  error?: unknown;
  traceparent?: string;
  traceId?: string;
  spanId?: string;
  parentSpanId?: string;
  requestId?: string;
  workspaceId?: string;
  actorUserId?: string;
  scope?: ObservabilityScope;
  method?: string;
  routeTemplate?: string;
  status?: number;
  durationMs?: number;
  coreId?: string;
  metadata?: Record<string, unknown>;
  originLabel?: 'app' | 'core_event' | 'browser_untrusted';
  occurredAt?: string;
  dedupeKey?: string;
  emitStdout?: boolean;
}

export interface StartSpanInput {
  kind: ObservabilitySpanKind;
  name: string;
  traceparent?: string;
  traceId?: string;
  parentSpanId?: string;
  workspaceId?: string;
  actorUserId?: string;
  scope?: ObservabilityScope;
  attributes?: Record<string, unknown>;
  isRemoteObserved?: boolean;
  alwaysSample?: boolean;
}

const DEFAULT_CAPS: ObservabilityStorageCaps = {
  maxGlobalLogs: 200_000,
  maxWorkspaceLogs: 25_000,
  maxGlobalSpans: 200_000,
  maxWorkspaceSpans: 25_000,
};

// Verified against ruangkit-core/src: insert_core_log emits info rows for
// mqtt/zigbee packets ("topic=... payloadBytes=..."), while diagnostics use
// tuya_cloud/tuya_local/tuya_discovery/tuya_ir and console uses module "console".
const ROUTINE_CORE_TELEMETRY_MODULE_RE =
  /^(?:mqtt|zigbee|telemetry|sensor|sensors|state|heartbeat|reading|readings|dps|periodic)$/i;
const ROUTINE_CORE_TELEMETRY_MSG_RE =
  /^(?:topic=\S+\s+payloadBytes=\d+\b)|(?:\b(?:periodic\s+state|sensor\s+reading|telemetry\s+payload|dps\s+update|heartbeat|state\s+synced|routine\s+telemetry)\b)/i;

const ALLOWED_LOG_METADATA_KEYS: ReadonlySet<string> = new Set([
  'module',
  'deviceId',
  'untrustedClientReport',
  'component',
  'coreId',
  'coreName',
  'stage',
  'errorCode',
  'retryable',
  'ruleId',
  'kind',
]);

const ALLOWED_SPAN_ATTRIBUTE_KEYS: ReadonlySet<string> = new Set([
  'method',
  'routeTemplate',
  'status',
  'coreName',
  'coreId',
  'ruleId',
  'stage',
  'errorCode',
  'retryable',
  'deviceId',
  'module',
  'kind',
]);

// Dedicated DB and Nexus spans are intentionally deferred for v1 (no recursive instrumentation).
function sanitizeSpanAttributes(raw: Record<string, unknown> | undefined): ObservabilitySpan['attributes'] {
  if (!raw) return undefined;
  const cleaned: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(raw)) {
    if ((k === 'path' || k === 'route' || k === 'routeTemplate') && typeof v === 'string') {
      cleaned.routeTemplate = toRouteTemplate(v, 200);
    } else {
      cleaned[k] = v;
    }
  }
  return sanitizeMetadata(cleaned, ALLOWED_SPAN_ATTRIBUTE_KEYS);
}

function randomSpanHex(): string {
  return crypto.randomBytes(8).toString('hex');
}

function mapCoreLevel(level: string): ObservabilitySeverity {
  const clean = level.trim().toLowerCase();
  if (clean === 'fatal' || clean === 'critical') return 'fatal';
  if (clean === 'error' || clean === 'err') return 'error';
  if (clean === 'warn' || clean === 'warning') return 'warn';
  if (clean === 'debug' || clean === 'trace') return 'debug';
  return 'info';
}

export class ObservabilityService {
  private readonly repo?: ObservabilityRepository;
  private readonly maxQueueSize: number;
  private readonly batchSize: number;
  private readonly flushIntervalMs: number;
  private readonly sampleRate: number;
  private readonly caps: ObservabilityStorageCaps;
  private readonly onPersistedEvent?: (event: ObservabilityLogEvent) => void;

  private readonly logQueue: ObservabilityLogRecord[] = [];
  private readonly spanQueue: ObservabilitySpan[] = [];
  private readonly touchedWorkspaces = new Set<string>();
  private readonly coreFailureHits = new Map<string, number[]>();
  private flushTimer: NodeJS.Timeout | null = null;
  private flushPromise: Promise<{ persistedLogs: number }> | null = null;
  private lastFlushPersistedLogs = 0;
  private flushCount = 0;
  private lastOutageWarnAt = 0;
  private droppedLogs = 0;
  private droppedSpans = 0;
  private closed = false;

  constructor(options: ObservabilityServiceOptions = {}) {
    this.repo = options.repo;
    this.maxQueueSize = Math.max(50, options.maxQueueSize ?? 2000);
    this.batchSize = Math.max(10, Math.min(200, options.batchSize ?? 50));
    this.flushIntervalMs = Math.max(50, options.flushIntervalMs ?? 500);
    const rawRate = options.sampleRate ?? 1;
    this.sampleRate = Number.isFinite(rawRate) ? Math.min(1, Math.max(0, rawRate)) : 1;
    this.caps = options.caps ?? DEFAULT_CAPS;
    this.onPersistedEvent = options.onPersistedEvent;

    if (this.repo) {
      setGlobalSpanRecorder((span) => this.recordSpan(span));
      this.flushTimer = setInterval(() => {
        void this.flush();
      }, this.flushIntervalMs);
      this.flushTimer.unref?.();
    }
  }

  getStats() {
    return {
      sampled: this.sampleRate < 1,
      sampleRate: this.sampleRate,
      droppedLogs: this.droppedLogs,
      droppedSpans: this.droppedSpans,
      queueDepth: this.logQueue.length + this.spanQueue.length,
      maxQueueDepth: this.maxQueueSize * 2,
    };
  }

  logEvent(input: LogEventInput): ObservabilityLogEvent {
    const ctx = getTraceContext();
    const isCoreEvent = input.originLabel === 'core_event';
    const tp = isCoreEvent ? input.traceparent : (input.traceparent ?? ctx?.traceparent);
    const fullTraceId =
      input.traceId ||
      (tp ? extractFullTraceId(tp) : '') ||
      (isCoreEvent ? '' : ctx?.traceId) ||
      undefined;
    const spanId = isCoreEvent ? input.spanId : (input.spanId ?? ctx?.spanId);
    const parentSpanId = input.parentSpanId ?? undefined;

    const workspaceId = input.workspaceId ?? ctx?.workspaceId;
    const actorUserId = input.actorUserId ?? ctx?.actorUserId;
    const scope = resolveTraceScope(input.scope ?? ctx?.scope, workspaceId, actorUserId);

    const extracted = input.error !== undefined ? extractErrorDetails(input.error) : null;
    const occurredAt = input.occurredAt && !Number.isNaN(Date.parse(input.occurredAt))
      ? new Date(input.occurredAt).toISOString()
      : nowIso();

    const event: ObservabilityLogRecord = {
      eventId: crypto.randomUUID(),
      occurredAt,
      ingestedAt: nowIso(),
      severity: input.severity,
      source: input.source,
      eventName: sanitizeDiagnosticText(input.eventName, 120),
      message: sanitizeDiagnosticText(input.message || extracted?.message || 'Event', 1000),
      ...(extracted ? {
        errorType: extracted.errorType,
        causeChain: extracted.causeChain,
        ...(extracted.stack ? { stack: extracted.stack } : {}),
      } : {}),
      ...(fullTraceId ? { traceId: fullTraceId } : {}),
      ...(spanId ? { spanId } : {}),
      ...(parentSpanId ? { parentSpanId } : {}),
      ...(tp ? { traceparent: tp } : {}),
      ...(input.requestId ?? ctx?.requestId ? { requestId: input.requestId ?? ctx?.requestId } : {}),
      ...(workspaceId ? { workspaceId } : {}),
      ...(actorUserId ? { actorUserId } : {}),
      scope,
      ...(input.method ? { method: input.method.toUpperCase().slice(0, 12) } : {}),
      ...(input.routeTemplate ? { routeTemplate: toRouteTemplate(input.routeTemplate, 200) } : {}),
      ...(typeof input.status === 'number' ? { status: input.status } : {}),
      ...(typeof input.durationMs === 'number' ? { durationMs: Math.max(0, Math.round(input.durationMs)) } : {}),
      ...(input.coreId ? { coreId: input.coreId.slice(0, 64) } : {}),
      ...(input.metadata ? { metadata: sanitizeMetadata(input.metadata, ALLOWED_LOG_METADATA_KEYS) } : {}),
      originLabel: input.originLabel ?? 'app',
      ...(input.dedupeKey ? { dedupeKey: input.dedupeKey.slice(0, 200) } : {}),
    };

    const shouldStdout =
      input.emitStdout ??
      (event.severity === 'error' || event.severity === 'fatal' || event.severity === 'warn');
    if (shouldStdout) {
      const line = JSON.stringify({
        level: event.severity,
        timestamp: event.occurredAt,
        eventName: event.eventName,
        source: event.source,
        scope: event.scope,
        ...(event.traceId ? { traceId: event.traceId } : {}),
        ...(event.workspaceId ? { workspaceId: event.workspaceId } : {}),
        ...(event.status !== undefined ? { status: event.status } : {}),
        ...(event.errorType ? { errorType: event.errorType } : {}),
        message: event.message,
      });
      if (event.severity === 'error' || event.severity === 'fatal') {
        console.error(line);
      } else if (event.severity === 'warn') {
        console.warn(line);
      } else {
        console.log(line);
      }
    }

    this.enqueueLog(event);
    if (event.scope !== 'operator') {
      this.onPersistedEvent?.(event);
    }
    return event;
  }

  ingestCoreLog(workspaceId: string, coreId: string, entry: CoreLogEntry): ObservabilityLogEvent | null {
    return this.ingestCoreLogDetailed(workspaceId, coreId, entry).event ?? null;
  }

  ingestCoreLogDetailed(
    workspaceId: string,
    coreId: string,
    entry: CoreLogEntry
  ): { status: 'queued' | 'excluded' | 'rate_limited' | 'invalid'; event?: ObservabilityLogEvent } {
    if (!workspaceId || !coreId || !entry || typeof entry.message !== 'string' || !entry.message.trim()) {
      return { status: 'invalid' };
    }
    const nowMs = Date.now();
    const parsedMs = entry.timestamp ? Date.parse(entry.timestamp) : nowMs;
    if (!Number.isFinite(parsedMs) || parsedMs < nowMs - OBSERVABILITY_RETENTION_MS || parsedMs > nowMs + 5 * 60 * 1000) {
      return { status: 'excluded' };
    }

    const severity = mapCoreLevel(entry.level || 'info');
    const mod = (entry.module || 'runtime').trim();
    if (
      (severity === 'debug' || severity === 'info') &&
      (ROUTINE_CORE_TELEMETRY_MODULE_RE.test(mod) || ROUTINE_CORE_TELEMETRY_MSG_RE.test(entry.message))
    ) {
      return { status: 'excluded' };
    }

    if (severity === 'warn' || severity === 'error' || severity === 'fatal') {
      const rateKey = `${coreId}:${mod}:${severity}`;
      const cutoff = nowMs - 60_000;
      const recent = (this.coreFailureHits.get(rateKey) ?? []).filter((ts) => ts > cutoff);
      if (recent.length >= 10) {
        return { status: 'rate_limited' };
      }
      recent.push(nowMs);
      this.coreFailureHits.set(rateKey, recent);
      if (this.coreFailureHits.size > 512) {
        const oldestKey = this.coreFailureHits.keys().next().value;
        if (oldestKey) this.coreFailureHits.delete(oldestKey);
      }
    }

    const validTp = isValidTraceparent(entry.traceparent) ? entry.traceparent : undefined;
    const traceId = validTp ? extractFullTraceId(validTp) : undefined;
    const spanId = validTp ? extractSpanId(validTp) : undefined;
    const occurredAt = new Date(parsedMs).toISOString();
    const dedupeInput = entry.id ? `id:${entry.id}` : `raw:${occurredAt}:${mod}:${entry.message}`;
    const dedupeHash = crypto.createHash('sha256').update(dedupeInput).digest('hex').slice(0, 32);
    const dedupeKey = `core:${coreId.slice(0, 48)}:${dedupeHash}`;

    const event = this.logEvent({
      severity,
      source: 'core',
      eventName: `core.${sanitizeDiagnosticText(mod, 48).toLowerCase()}`,
      message: sanitizeDiagnosticText(entry.message, 1000),
      occurredAt,
      traceparent: validTp,
      traceId,
      spanId,
      workspaceId,
      scope: 'workspace',
      coreId,
      originLabel: 'core_event',
      dedupeKey,
      emitStdout: false,
      metadata: {
        module: sanitizeDiagnosticText(mod, 48),
        ...(entry.deviceId ? { deviceId: sanitizeDiagnosticText(String(entry.deviceId), 64) } : {}),
      },
    });
    return { status: 'queued', event };
  }

  async withSpan<T>(input: StartSpanInput, fn: () => Promise<T> | T): Promise<T> {
    const ctx = getTraceContext();
    const tp = input.traceparent ?? ctx?.traceparent;
    const traceId = input.traceId || (tp ? extractFullTraceId(tp) : '') || ctx?.traceId || '';
    if (!traceId) {
      return await fn();
    }

    const spanId = randomSpanHex();
    const parentSpanId = input.parentSpanId ?? ctx?.spanId;
    const startedAt = nowIso();
    const startPerf = performance.now();

    const workspaceId = input.workspaceId ?? ctx?.workspaceId;
    const actorUserId = input.actorUserId ?? ctx?.actorUserId;
    const scope = resolveTraceScope(input.scope ?? ctx?.scope, workspaceId, actorUserId);

    const childTraceparent = `00-${traceId}-${spanId}-01`;
    const childCtx = {
      traceId,
      traceparent: childTraceparent,
      spanId,
      requestId: ctx?.requestId,
      workspaceId,
      actorUserId,
      scope,
    };

    let status: 'ok' | 'error' = 'ok';
    let statusCode: number | undefined;
    let errorType: string | undefined;
    let errorMessage: string | undefined;

    try {
      return await runWithTraceContext(childCtx, fn);
    } catch (err) {
      status = 'error';
      const extracted = extractErrorDetails(err);
      errorType = extracted.errorType;
      errorMessage = extracted.message;
      if (err && typeof err === 'object' && 'status' in err && typeof (err as { status?: unknown }).status === 'number') {
        statusCode = (err as { status: number }).status;
      }
      throw err;
    } finally {
      const endedAt = nowIso();
      const durationMs = Math.max(0, Math.round(performance.now() - startPerf));
      const latestCtx = getTraceContext() ?? childCtx;
      const finalWorkspaceId = input.workspaceId ?? latestCtx.workspaceId ?? workspaceId;
      const finalActorId = input.actorUserId ?? latestCtx.actorUserId ?? actorUserId;
      const finalScope = resolveTraceScope(input.scope ?? latestCtx.scope ?? scope, finalWorkspaceId, finalActorId);

      this.recordSpan(
        {
          spanId,
          ...(parentSpanId ? { parentSpanId } : {}),
          traceId,
          traceparent: childTraceparent,
          ...(finalWorkspaceId ? { workspaceId: finalWorkspaceId } : {}),
          ...(finalActorId ? { actorUserId: finalActorId } : {}),
          scope: finalScope,
          kind: input.kind,
          name: input.name,
          status,
          ...(statusCode !== undefined ? { statusCode } : {}),
          startedAt,
          endedAt,
          durationMs,
          ...(errorType ? { errorType } : {}),
          ...(errorMessage ? { errorMessage } : {}),
          ...(input.attributes ? { attributes: sanitizeSpanAttributes(input.attributes) } : {}),
          isRemoteObserved: Boolean(input.isRemoteObserved),
        },
        Boolean(input.alwaysSample)
      );
    }
  }

  recordSpan(span: ObservabilitySpan, alwaysSample = false): void {
    if (!this.repo || this.closed) return;
    const keep =
      span.status === 'error' ||
      alwaysSample ||
      this.sampleRate >= 1 ||
      Math.random() < this.sampleRate;
    if (!keep) return;

    const finalScope = resolveTraceScope(span.scope, span.workspaceId, span.actorUserId);

    const sanitized: ObservabilitySpan = {
      ...span,
      scope: finalScope,
      name: sanitizeDiagnosticText(span.name, 160),
      ...(span.errorType ? { errorType: sanitizeDiagnosticText(span.errorType, 120) } : {}),
      ...(span.errorMessage ? { errorMessage: sanitizeDiagnosticText(span.errorMessage, 400) } : {}),
      ...(span.attributes ? { attributes: sanitizeSpanAttributes(span.attributes as Record<string, unknown>) } : {}),
    };
    this.enqueueSpan(sanitized);
  }

  private enqueueLog(record: ObservabilityLogRecord): void {
    if (!this.repo || this.closed) return;
    const isHighPriority = record.severity === 'warn' || record.severity === 'error' || record.severity === 'fatal';
    const highWater = Math.floor(this.maxQueueSize * 0.8);

    if (this.logQueue.length >= highWater && !isHighPriority) {
      this.droppedLogs += 1;
      return;
    }

    if (this.logQueue.length >= this.maxQueueSize) {
      if (isHighPriority) {
        const lowIdx = this.logQueue.findIndex((item) => item.severity === 'debug' || item.severity === 'info');
        if (lowIdx >= 0) {
          this.logQueue.splice(lowIdx, 1);
          this.droppedLogs += 1;
        } else {
          this.droppedLogs += 1;
          return;
        }
      } else {
        this.droppedLogs += 1;
        return;
      }
    }

    this.logQueue.push(record);
    if (record.workspaceId) this.touchedWorkspaces.add(record.workspaceId);
    if (this.logQueue.length >= this.batchSize) {
      void this.flush();
    }
  }

  private enqueueSpan(span: ObservabilitySpan): void {
    if (!this.repo || this.closed) return;
    if (this.spanQueue.length >= this.maxQueueSize) {
      if (span.status === 'error') {
        const okIdx = this.spanQueue.findIndex((item) => item.status === 'ok');
        if (okIdx >= 0) {
          this.spanQueue.splice(okIdx, 1);
          this.droppedSpans += 1;
        } else {
          this.droppedSpans += 1;
          return;
        }
      } else {
        this.droppedSpans += 1;
        return;
      }
    }

    this.spanQueue.push(span);
    if (span.workspaceId) this.touchedWorkspaces.add(span.workspaceId);
    if (this.spanQueue.length >= this.batchSize) {
      void this.flush();
    }
  }

  async flush(): Promise<{ persistedLogs: number }> {
    if (!this.repo) return { persistedLogs: 0 };
    if (this.flushPromise) return this.flushPromise;
    if (this.logQueue.length === 0 && this.spanQueue.length === 0) return { persistedLogs: 0 };

    this.flushPromise = this.runFlushLoop().finally(() => {
      this.flushPromise = null;
    });
    return this.flushPromise;
  }

  private async runFlushLoop(): Promise<{ persistedLogs: number }> {
    if (!this.repo) return { persistedLogs: 0 };
    let persistedLogs = 0;
    while (this.logQueue.length > 0 || this.spanQueue.length > 0) {
      const logBatch = this.logQueue.splice(0, this.batchSize);
      const spanBatch = this.spanQueue.splice(0, this.batchSize);

      try {
        if (logBatch.length > 0) {
          persistedLogs += await this.repo.insertLogBatch(logBatch);
        }
        if (spanBatch.length > 0) {
          await this.repo.insertSpanBatch(spanBatch);
        }
        this.flushCount += 1;
        if (this.flushCount % 20 === 0 && this.touchedWorkspaces.size > 0) {
          const wsList = [...this.touchedWorkspaces];
          this.touchedWorkspaces.clear();
          await this.repo.enforceStorageCaps(this.caps, wsList);
        }
      } catch (err) {
        const now = Date.now();
        if (now - this.lastOutageWarnAt >= 30_000) {
          this.lastOutageWarnAt = now;
          console.error(
            '[observability] Async persistence error (non-blocking):',
            sanitizeDiagnosticText(err instanceof Error ? err.message : String(err), 300)
          );
        }
        this.droppedLogs += logBatch.length;
        this.droppedSpans += spanBatch.length;
        break;
      }
    }
    this.lastFlushPersistedLogs = persistedLogs;
    return { persistedLogs };
  }

  async close(): Promise<void> {
    if (this.closed) return;
    if (this.flushTimer) {
      clearInterval(this.flushTimer);
      this.flushTimer = null;
    }
    await this.flush();
    this.closed = true;
  }
}
