import { extractFullTraceId, extractTraceId, nowIso, type ObservabilityScope } from '@ruangkit/contracts';
import type { PostgresDatabase } from './PostgresDatabase.ts';
import type { ObservabilityService } from './observability/ObservabilityService.ts';
import { getTraceContext } from './observability/ObservabilityContext.ts';
import {
  extractErrorDetails,
  sanitizeDiagnosticText,
  MAX_DIAGNOSTIC_MESSAGE_CHARS,
  MAX_DIAGNOSTIC_STACK_CHARS,
} from './observability/redaction.ts';

export { sanitizeDiagnosticText };

export interface ServerTraceRecord {
  traceId: string;
  traceparent: string;
  timestamp: string;
  status: number;
  source: 'http' | 'ws' | 'core-proxy';
  location: string;
  originalMessage: string;
  errorType?: string;
  stack?: string;
  userId?: string;
  workspaceId?: string;
}

const MAX_TRACES = 500;
const MAX_PENDING_TRACE_WRITES = 32;

export class TraceErrorLogger {
  private readonly db?: PostgresDatabase;
  private readonly observability?: ObservabilityService;
  private readonly ring: ServerTraceRecord[] = [];
  private persistingErrorLogged = false;
  private pendingWrites = 0;

  constructor(db?: PostgresDatabase, observability?: ObservabilityService) {
    this.db = db;
    this.observability = observability;
  }

  record(params: {
    status: number;
    traceparent: string;
    source: ServerTraceRecord['source'];
    location: string;
    error: unknown;
    userId?: string;
    workspaceId?: string;
    scope?: ObservabilityScope;
    method?: string;
    routeTemplate?: string;
    durationMs?: number;
  }): ServerTraceRecord {
    const ctx = getTraceContext();
    const details = extractErrorDetails(params.error);
    const actorUserId = params.userId ?? ctx?.actorUserId;
    const workspaceId = params.workspaceId ?? ctx?.workspaceId;
    const entry: ServerTraceRecord = {
      traceId: extractTraceId(params.traceparent),
      traceparent: params.traceparent,
      timestamp: nowIso(),
      status: params.status,
      source: params.source,
      location: sanitizeDiagnosticText(params.location, 300),
      originalMessage: details.message.slice(0, MAX_DIAGNOSTIC_MESSAGE_CHARS),
      errorType: details.errorType,
      stack: details.stack ? details.stack.slice(0, MAX_DIAGNOSTIC_STACK_CHARS) : undefined,
      userId: actorUserId,
      workspaceId,
    };

    this.ring.unshift(entry);
    if (this.ring.length > MAX_TRACES) {
      this.ring.length = MAX_TRACES;
    }

    if (this.observability) {
      const obsSource = params.source === 'core-proxy' ? 'core' : params.source;
      this.observability.logEvent({
        severity: params.status >= 500 ? 'error' : 'warn',
        source: obsSource,
        eventName: `${obsSource}.error`,
        message: `${entry.location}: ${entry.originalMessage}`,
        error: params.error,
        traceparent: params.traceparent,
        traceId: extractFullTraceId(params.traceparent) || ctx?.traceId,
        workspaceId,
        actorUserId,
        scope: params.scope ?? (workspaceId ? 'workspace' : actorUserId ? 'actor' : 'operator'),
        method: params.method,
        routeTemplate: params.routeTemplate ?? entry.location,
        status: params.status,
        durationMs: params.durationMs,
        emitStdout: false,
      });
    }

    if (this.db && this.pendingWrites < MAX_PENDING_TRACE_WRITES) {
      this.pendingWrites += 1;
      void this.db
        .query(
          `INSERT INTO trace_errors (trace_id, traceparent, source, location, status, error_message, stack, created_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
          [
            entry.traceId,
            entry.traceparent,
            entry.source,
            entry.location,
            entry.status,
            entry.originalMessage,
            entry.stack ?? null,
            entry.timestamp,
          ]
        )
        .then(() =>
          this.db!.query(
            `DELETE FROM trace_errors
             WHERE id NOT IN (
               SELECT id FROM trace_errors ORDER BY created_at DESC, id DESC LIMIT $1
             )`,
            [MAX_TRACES]
          )
        )
        .catch((dbErr) => {
          if (!this.persistingErrorLogged) {
            this.persistingErrorLogged = true;
            console.error(
              'Failed to persist trace error:',
              sanitizeDiagnosticText(dbErr instanceof Error ? dbErr.message : String(dbErr), 300)
            );
          }
        })
        .finally(() => {
          this.pendingWrites = Math.max(0, this.pendingWrites - 1);
        });
    }

    // Structured W3C + ISO 8601 server log (never returned to client on 5xx)
    console.error(
      JSON.stringify({
        level: 'error',
        timestamp: entry.timestamp,
        traceparent: entry.traceparent,
        traceId: entry.traceId,
        status: entry.status,
        source: entry.source,
        location: entry.location,
        error: entry.originalMessage,
      })
    );
    return entry;
  }

  async getByTraceId(traceId: string): Promise<ServerTraceRecord | undefined> {
    const clean = traceId.trim().toLowerCase();
    const inRing = this.ring.find((r) => r.traceId.toLowerCase() === clean);
    if (inRing || !this.db) return inRing;
    const res = await this.db.query<{
      trace_id: string;
      traceparent: string;
      source: ServerTraceRecord['source'];
      location: string;
      status: number;
      error_message: string;
      stack: string | null;
      created_at: Date | string;
    }>(
      `SELECT trace_id, traceparent, source, location, status, error_message, stack, created_at
       FROM trace_errors WHERE LOWER(trace_id) = $1 LIMIT 1`,
      [clean]
    );
    const row = res.rows[0];
    if (!row) return undefined;
    return {
      traceId: row.trace_id,
      traceparent: row.traceparent,
      source: row.source,
      location: row.location,
      status: row.status,
      originalMessage: row.error_message,
      stack: row.stack ?? undefined,
      timestamp: row.created_at instanceof Date ? row.created_at.toISOString() : String(row.created_at),
    };
  }

  async listRecent(limit = 50): Promise<ServerTraceRecord[]> {
    const safeLimit = Math.min(200, Math.max(1, limit));
    if (!this.db) {
      return this.ring.slice(0, safeLimit);
    }
    const res = await this.db.query<{
      trace_id: string;
      traceparent: string;
      source: ServerTraceRecord['source'];
      location: string;
      status: number;
      error_message: string;
      stack: string | null;
      created_at: Date | string;
    }>(
      `SELECT trace_id, traceparent, source, location, status, error_message, stack, created_at
       FROM trace_errors ORDER BY created_at DESC LIMIT $1`,
      [safeLimit]
    );
    return res.rows.map((row) => ({
      traceId: row.trace_id,
      traceparent: row.traceparent,
      source: row.source,
      location: row.location,
      status: row.status,
      originalMessage: row.error_message,
      stack: row.stack ?? undefined,
      timestamp: row.created_at instanceof Date ? row.created_at.toISOString() : String(row.created_at),
    }));
  }
}
