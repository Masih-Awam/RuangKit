import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { openSqliteDatabase } from '../../src/infrastructure/SqliteDatabase.ts';
import { TraceErrorLogger } from '../../src/infrastructure/TraceErrorLogger.ts';
import { badGatewayError } from '../../src/domain/errors.ts';
import { createTraceparent } from '@ruangkit/contracts';

describe('server/infrastructure/TraceErrorLogger', () => {
  const dirs: string[] = [];

  afterEach(() => {
    vi.restoreAllMocks();
    for (const d of dirs) {
      fs.rmSync(d, { recursive: true, force: true });
    }
    dirs.length = 0;
  });

  it('persists errors across SQLite restarts and covers nullable stacks and list clamping', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});

    const rows: Array<Record<string, unknown>> = [];
    const pgDb = {
      query: async (sql: string, params: unknown[] = []) => {
        if (sql.includes('INSERT INTO trace_errors')) {
          const [trace_id, traceparent, source, location, status, error_message, stack, created_at] = params;
          rows.push({ trace_id, traceparent, source, location, status, error_message, stack, created_at });
          return { rows: [] };
        }
        if (sql.includes('WHERE LOWER(trace_id) = $1')) {
          const found = rows.find((r) => String(r.trace_id).toLowerCase() === String(params[0]).toLowerCase());
          return { rows: found ? [found] : [] };
        }
        if (sql.includes('SELECT trace_id, traceparent')) {
          const limit = Number(params[0] ?? 20);
          return { rows: [...rows].reverse().slice(0, limit) };
        }
        return { rows: [] };
      },
    } as never;

    const logger1 = new TraceErrorLogger(pgDb);
    const tp = createTraceparent();
    const err = badGatewayError('Upstream Core failed with DB password mismatch');

    const rec = logger1.record({
      status: err.status,
      traceparent: tp,
      source: 'ws',
      location: '/ws#mqtt:publish',
      error: err,
    });
    await new Promise((r) => setTimeout(r, 10));

    const logger2 = new TraceErrorLogger(pgDb);
    const found = await logger2.getByTraceId(rec.traceId);
    expect(found).toBeTruthy();
    expect(found?.traceparent).toBe(tp);
    expect(found?.originalMessage).toContain('Upstream Core failed');
    expect(found?.location).toBe('/ws#mqtt:publish');
    expect(found?.stack).toBeTruthy();
    expect(await logger2.listRecent(10)).toHaveLength(1);
    expect((await logger2.listRecent(10))[0].stack).toBeTruthy();
  });

  it('records Error without stack, string errors, and nullable stack rows', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const logger = new TraceErrorLogger();
    const errNoStack = new Error('boom-no-stack');
    errNoStack.stack = undefined;

    const r1 = logger.record({
      status: 500,
      traceparent: createTraceparent(),
      source: 'http',
      location: '/api/test',
      error: errNoStack,
    });
    const r2 = logger.record({
      status: 502,
      traceparent: createTraceparent(),
      source: 'core-proxy',
      location: '/proxy',
      error: 'string-failure',
    });

    expect(await logger.getByTraceId('missing')).toBeUndefined();
    expect((await logger.getByTraceId(r1.traceId.toUpperCase()))?.stack).toBeUndefined();
    expect((await logger.getByTraceId(r2.traceId))?.originalMessage).toBe('string-failure');

    expect(await logger.listRecent(0)).toHaveLength(1);
    expect(await logger.listRecent(500)).toHaveLength(2);
    expect(await logger.listRecent()).toHaveLength(2);
  });
});
