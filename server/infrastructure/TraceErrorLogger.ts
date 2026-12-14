import type { DatabaseSync } from 'node:sqlite';
import { extractTraceId, nowIso } from '../../src/domain/standards.ts';
import { openSqliteDatabase } from './SqliteDatabase.ts';

export interface ServerTraceRecord {
  traceId: string;
  traceparent: string;
  timestamp: string;
  status: number;
  source: 'http' | 'ws' | 'core-proxy';
  location: string;
  originalMessage: string;
  stack?: string;
}

const MAX_TRACES = 500;

export class TraceErrorLogger {
  private readonly db: DatabaseSync;

  constructor(db?: DatabaseSync) {
    this.db = db ?? openSqliteDatabase(':memory:');
  }

  record(params: {
    status: number;
    traceparent: string;
    source: ServerTraceRecord['source'];
    location: string;
    error: unknown;
  }): ServerTraceRecord {
    const errObj = params.error instanceof Error ? params.error : new Error(String(params.error));
    const entry: ServerTraceRecord = {
      traceId: extractTraceId(params.traceparent),
      traceparent: params.traceparent,
      timestamp: nowIso(),
      status: params.status,
      source: params.source,
      location: params.location,
      originalMessage: errObj.message,
      stack: errObj.stack,
    };

    this.db
      .prepare(
        `INSERT INTO trace_errors (trace_id, traceparent, timestamp, status, source, location, original_message, stack)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        entry.traceId,
        entry.traceparent,
        entry.timestamp,
        entry.status,
        entry.source,
        entry.location,
        entry.originalMessage,
        entry.stack ?? null
      );

    this.db
      .prepare(
        `DELETE FROM trace_errors WHERE id NOT IN (
           SELECT id FROM trace_errors ORDER BY id DESC LIMIT ?
         )`
      )
      .run(MAX_TRACES);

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

  getByTraceId(traceId: string): ServerTraceRecord | undefined {
    const clean = traceId.trim().toLowerCase();
    const row = this.db
      .prepare(
        `SELECT trace_id, traceparent, timestamp, status, source, location, original_message, stack
         FROM trace_errors WHERE lower(trace_id) = ? ORDER BY id DESC LIMIT 1`
      )
      .get(clean) as
      | {
          trace_id: string;
          traceparent: string;
          timestamp: string;
          status: number;
          source: ServerTraceRecord['source'];
          location: string;
          original_message: string;
          stack: string | null;
        }
      | undefined;

    if (!row) return undefined;
    return {
      traceId: row.trace_id,
      traceparent: row.traceparent,
      timestamp: row.timestamp,
      status: row.status,
      source: row.source,
      location: row.location,
      originalMessage: row.original_message,
      ...(row.stack ? { stack: row.stack } : {}),
    };
  }

  listRecent(limit = 50): ServerTraceRecord[] {
    const safeLimit = Math.min(200, Math.max(1, limit));
    const rows = this.db
      .prepare(
        `SELECT trace_id, traceparent, timestamp, status, source, location, original_message, stack
         FROM trace_errors ORDER BY id DESC LIMIT ?`
      )
      .all(safeLimit) as Array<{
      trace_id: string;
      traceparent: string;
      timestamp: string;
      status: number;
      source: ServerTraceRecord['source'];
      location: string;
      original_message: string;
      stack: string | null;
    }>;

    return rows.map((row) => ({
      traceId: row.trace_id,
      traceparent: row.traceparent,
      timestamp: row.timestamp,
      status: row.status,
      source: row.source,
      location: row.location,
      originalMessage: row.original_message,
      ...(row.stack ? { stack: row.stack } : {}),
    }));
  }
}
