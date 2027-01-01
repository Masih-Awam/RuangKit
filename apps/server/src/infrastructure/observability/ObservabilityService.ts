import crypto from 'node:crypto';
import {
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
import { getTraceContext, runWithTraceContext, setGlobalSpanRecorder } from './ObservabilityContext.ts';
import type {
  ObservabilityLogRecord,
  ObservabilityRepository,
  ObservabilityStorageCaps,
} from './ObservabilityRepository.ts';
import { extractErrorDetails, sanitizeDiagnosticText, sanitizeMetadata } from './redaction.ts';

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
  private flushTimer: NodeJS.Timeout | null = null;
  private flushing = false;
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
    let scope: ObservabilityScope = input.scope ?? ctx?.scope ?? (workspaceId ? 'workspace' : actorUserId ? 'actor' : 'operator');
    if (scope === 'workspace' && !workspaceId) scope = 'operator';
    if (scope === 'actor' && !actorUserId) scope = 'operator';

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
      ...(input.routeTemplate ? { routeTemplate: sanitizeDiagnosticText(input.routeTemplate, 200) } : {}),
      ...(typeof input.status === 'number' ? { status: input.status } : {}),
      ...(typeof input.durationMs === 'number' ? { durationMs: Math.max(0, Math.round(input.durationMs)) } : {}),
      ...(input.coreId ? { coreId: input.coreId.slice(0, 64) } : {}),
      ...(input.metadata ? { metadata: sanitizeMetadata(input.metadata) } : {}),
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
    if (!workspaceId || !coreId || !entry || typeof entry.message !== 'string') return null;
    const validTp = isValidTraceparent(entry.traceparent) ? entry.traceparent : undefined;
    const traceId = validTp ? extractFullTraceId(validTp) : undefined;
    const spanId = validTp ? extractSpanId(validTp) : undefined;
    const occurredAt = entry.timestamp && !Number.isNaN(Date.parse(entry.timestamp))
      ? new Date(entry.timestamp).toISOString()
      : nowIso();
    const dedupeKey = `core:${coreId}:${entry.id || `${occurredAt}:${entry.module}:${entry.message.slice(0, 64)}`}`;

    return this.logEvent({
      severity: mapCoreLevel(entry.level || 'info'),
      source: 'core',
      eventName: `core.${sanitizeDiagnosticText(entry.module || 'runtime', 48).toLowerCase()}`,
      message: entry.message,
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
        module: entry.module || 'runtime',
        ...(entry.deviceId ? { deviceId: entry.deviceId } : {}),
      },
    });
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
    let scope: ObservabilityScope = input.scope ?? ctx?.scope ?? (workspaceId ? 'workspace' : actorUserId ? 'actor' : 'operator');
    if (scope === 'workspace' && !workspaceId) scope = 'operator';
    if (scope === 'actor' && !actorUserId) scope = 'operator';

    const childCtx = {
      traceId,
      traceparent: tp || `00-${traceId}-${spanId}-01`,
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
      const keep =
        status === 'error' ||
        input.alwaysSample ||
        this.sampleRate >= 1 ||
        Math.random() < this.sampleRate;

      if (keep) {
        const latestCtx = getTraceContext() ?? childCtx;
        const finalWorkspaceId = input.workspaceId ?? latestCtx.workspaceId ?? workspaceId;
        const finalActorId = input.actorUserId ?? latestCtx.actorUserId ?? actorUserId;
        let finalScope = input.scope ?? latestCtx.scope ?? scope;
        if (finalScope === 'workspace' && !finalWorkspaceId) finalScope = 'operator';
        if (finalScope === 'actor' && !finalActorId) finalScope = 'operator';

        this.enqueueSpan({
          spanId,
          ...(parentSpanId ? { parentSpanId } : {}),
          traceId,
          ...(tp ? { traceparent: tp } : {}),
          ...(finalWorkspaceId ? { workspaceId: finalWorkspaceId } : {}),
          ...(finalActorId ? { actorUserId: finalActorId } : {}),
          scope: finalScope,
          kind: input.kind,
          name: sanitizeDiagnosticText(input.name, 160),
          status,
          ...(statusCode !== undefined ? { statusCode } : {}),
          startedAt,
          endedAt,
          durationMs,
          ...(errorType ? { errorType } : {}),
          ...(errorMessage ? { errorMessage } : {}),
          ...(input.attributes ? { attributes: sanitizeMetadata(input.attributes) } : {}),
          isRemoteObserved: Boolean(input.isRemoteObserved),
        });
      }
    }
  }

  recordSpan(span: ObservabilitySpan): void {
    this.enqueueSpan(span);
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

  async flush(): Promise<void> {
    if (!this.repo || this.flushing) return;
    if (this.logQueue.length === 0 && this.spanQueue.length === 0) return;

    this.flushing = true;
    try {
      while (this.logQueue.length > 0 || this.spanQueue.length > 0) {
        const logBatch = this.logQueue.splice(0, this.batchSize);
        const spanBatch = this.spanQueue.splice(0, this.batchSize);

        try {
          if (logBatch.length > 0) {
            await this.repo.insertLogBatch(logBatch);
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
    } finally {
      this.flushing = false;
    }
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
