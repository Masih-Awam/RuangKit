import { extractTraceId, nowIso } from '@ruangkit/contracts';
import type { PostgresDatabase } from './PostgresDatabase.ts';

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
  private readonly db?: PostgresDatabase;
  private readonly ring: ServerTraceRecord[] = [];

  constructor(db?: PostgresDatabase) {
    this.db = db;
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

    this.ring.unshift(entry);
    if (this.ring.length > MAX_TRACES) {
      this.ring.length = MAX_TRACES;
    }

    if (this.db) {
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
          console.error('Failed to persist trace error:', dbErr instanceof Error ? dbErr.message : String(dbErr));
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
