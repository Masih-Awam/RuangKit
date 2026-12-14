import { describe, it, expect, vi, afterEach } from 'vitest';
import {
  nowIso,
  formatIsoDate,
  formatIsoTime,
  createTraceparent,
  isValidTraceparent,
  extractTraceId,
  createProblem,
  WS_CLIENT_ACTIONS,
} from '../../../../src/domain/standards.ts';

describe('src/domain/standards', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('formats ISO timestamps, dates, and times with valid and invalid inputs', () => {
    const fixed = new Date('2026-01-02T03:04:05.000Z');
    expect(nowIso(fixed)).toBe('2026-01-02T03:04:05.000Z');
    expect(formatIsoDate('2026-01-02T03:04:05.000Z')).toBe('2026-01-02');
    expect(formatIsoDate('not-a-date')).toBe('not-a-date');
    expect(formatIsoTime('2026-01-02T03:04:05.000Z')).toBe('03:04:05Z');
    expect(formatIsoTime('bad-time')).toBe('bad-time');
  });

  it('generates and validates W3C traceparent headers with Web Crypto and Math.random fallback', () => {
    const tp = createTraceparent();
    expect(isValidTraceparent(tp)).toBe(true);
    expect(isValidTraceparent(123)).toBe(false);
    expect(extractTraceId()).toBe('--------');
    expect(extractTraceId('invalid')).toBe('invalid');
    expect(extractTraceId(tp)).toHaveLength(8);

    vi.stubGlobal('crypto', undefined);
    const fallbackTp = createTraceparent();
    expect(isValidTraceparent(fallbackTp)).toBe(true);
  });

  it('builds RFC 9457 ProblemDetail and masks 5xx details', () => {
    const tp = createTraceparent();
    const p500 = createProblem(
      500,
      'Err',
      'SENSITIVE_STACK_TRACE_LEAK',
      'err',
      '/api/x',
      tp,
      { a: 'bad' }
    );
    expect(p500.detail).toBe('Internal service error. Check server logs using Trace ID.');
    expect(p500.detail.includes('SENSITIVE_STACK_TRACE_LEAK')).toBe(false);
    expect(p500.instance).toBe('/api/x');
    expect(p500.traceId).toBe(extractTraceId(tp));
    expect(p500.fieldErrors).toEqual({ a: 'bad' });

    const p400 = createProblem(400, 'Bad', 'bad input');
    expect(p400.type).toBe('https://ruangkit.io/problems/request-error');
    expect(p400.detail).toBe('bad input');
    expect(p400.instance).toBeUndefined();
    expect(p400.traceId).toBeUndefined();
    expect(p400.fieldErrors).toBeUndefined();

    const pEmptyFields = createProblem(422, 'Err', 'bad', 'slug', undefined, undefined, {});
    expect(pEmptyFields.fieldErrors).toBeUndefined();
    expect(WS_CLIENT_ACTIONS.length).toBeGreaterThan(10);
  });
});
