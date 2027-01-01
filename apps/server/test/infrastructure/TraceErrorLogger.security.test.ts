import { describe, expect, it, vi } from 'vitest';
import { sanitizeDiagnosticText, TraceErrorLogger } from '../../src/infrastructure/TraceErrorLogger.ts';
import type { PostgresDatabase } from '../../src/infrastructure/PostgresDatabase.ts';

describe('server/infrastructure/TraceErrorLogger.security', () => {
  it('redacts bearer tokens, URL credentials, rksec ciphertexts, multiword quoted secrets, and location query params', () => {
    const raw =
      'Bearer eyJhbGciOiJFUzI1NiJ9.abc.def failed connecting postgresql://admin:supersecret@db.internal:5432/app ' +
      'with rksec:v1:nonce123:tag456:body789 and "password": "my multi word secret" and "cookie": "ruangkit_refresh=xyz; other=1"';
    const clean = sanitizeDiagnosticText(raw);
    expect(clean).not.toContain('eyJhbGciOiJFUzI1NiJ9');
    expect(clean).not.toContain('supersecret');
    expect(clean).not.toContain('body789');
    expect(clean).not.toContain('my multi word secret');
    expect(clean).not.toContain('ruangkit_refresh=xyz');
    expect(clean).toContain('Bearer [REDACTED]');
    expect(clean).toContain('postgresql://***:***@db.internal:5432/app');
    expect(clean).toContain('rksec:v1:[REDACTED]');

    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const logger = new TraceErrorLogger();
    const rec = logger.record({
      status: 500,
      traceparent: '00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01',
      source: 'http',
      location: 'GET /api/callback?token=secret123&code=abc',
      error: new Error('boom'),
    });
    expect(rec.location).not.toContain('secret123');
    expect(rec.location).not.toContain('abc');
    expect(rec.location).toContain('token=[REDACTED]');
    errSpy.mockRestore();
  });

  it('caps message length and handles trace persistence failure non-recursively', async () => {
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const mockDb = {
      query: vi.fn(async () => {
        throw new Error('DB write failed');
      }),
    } as unknown as PostgresDatabase;

    const logger = new TraceErrorLogger(mockDb);
    const entry = logger.record({
      status: 500,
      traceparent: '00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01',
      source: 'http',
      location: 'GET /api/test',
      error: new Error('x'.repeat(1500)),
    });
    expect(entry.originalMessage.length).toBeLessThanOrEqual(1001);
    await new Promise((r) => setTimeout(r, 20));
    expect(mockDb.query).toHaveBeenCalledTimes(1);
    errSpy.mockRestore();
  });

  it('bounds pending trace DB writes to 32 during outage', async () => {
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const pending: Array<() => void> = [];
    const mockDb = {
      query: vi.fn(() => new Promise<void>((resolve) => { pending.push(resolve); })),
    } as unknown as PostgresDatabase;

    const logger = new TraceErrorLogger(mockDb);
    for (let i = 0; i < 45; i += 1) {
      logger.record({
        status: 500,
        traceparent: '00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01',
        source: 'http',
        location: 'GET /api/test',
        error: new Error(`err-${i}`),
      });
    }
    expect(mockDb.query).toHaveBeenCalledTimes(32);
    while (pending.length > 0) pending.shift()!();
    await new Promise((r) => setTimeout(r, 10));
    errSpy.mockRestore();
  });
});
