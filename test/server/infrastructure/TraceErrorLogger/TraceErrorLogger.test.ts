import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { openSqliteDatabase } from '../../../../server/infrastructure/SqliteDatabase.ts';
import { TraceErrorLogger } from '../../../../server/infrastructure/TraceErrorLogger.ts';
import { badGatewayError } from '../../../../server/domain/errors.ts';
import { createTraceparent } from '../../../../src/domain/standards.ts';

describe('server/infrastructure/TraceErrorLogger', () => {
  const dirs: string[] = [];

  afterEach(() => {
    vi.restoreAllMocks();
    for (const d of dirs) {
      fs.rmSync(d, { recursive: true, force: true });
    }
    dirs.length = 0;
  });

  it('persists errors across SQLite restarts and covers nullable stacks and list clamping', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});

    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rk-trace-'));
    dirs.push(dir);
    const dbFile = path.join(dir, 'trace.db');
    const db1 = openSqliteDatabase(dbFile);
    const logger1 = new TraceErrorLogger(db1);
    const tp = createTraceparent();
    const err = badGatewayError('Upstream Core failed with DB password mismatch');

    const rec = logger1.record({
      status: err.status,
      traceparent: tp,
      source: 'ws',
      location: '/ws#mqtt:publish',
      error: err,
    });
    db1.close();

    const db2 = openSqliteDatabase(dbFile);
    const logger2 = new TraceErrorLogger(db2);
    const found = logger2.getByTraceId(rec.traceId);
    expect(found).toBeTruthy();
    expect(found?.traceparent).toBe(tp);
    expect(found?.originalMessage).toContain('Upstream Core failed');
    expect(found?.location).toBe('/ws#mqtt:publish');
    expect(found?.stack).toBeTruthy();
    expect(logger2.listRecent(10)).toHaveLength(1);
    expect(logger2.listRecent(10)[0].stack).toBeTruthy();
    db2.close();
  });

  it('records Error without stack, string errors, and nullable stack rows', () => {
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

    expect(logger.getByTraceId('missing')).toBeUndefined();
    expect(logger.getByTraceId(r1.traceId.toUpperCase())?.stack).toBeUndefined();
    expect(logger.getByTraceId(r2.traceId)?.originalMessage).toBe('string-failure');

    expect(logger.listRecent(0)).toHaveLength(1);
    expect(logger.listRecent(500)).toHaveLength(2);
    expect(logger.listRecent()).toHaveLength(2);
  });
});
