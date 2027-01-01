import { describe, expect, it } from 'vitest';
import {
  OBSERVABILITY_RETENTION_DAYS,
  OBSERVABILITY_RETENTION_MS,
  createTraceparent,
  extractFullTraceId,
  extractSpanId,
  extractTraceId,
} from '../src/index.ts';

describe('observability contracts', () => {
  it('defines fixed 7-day retention constants', () => {
    expect(OBSERVABILITY_RETENTION_DAYS).toBe(7);
    expect(OBSERVABILITY_RETENTION_MS).toBe(7 * 24 * 60 * 60 * 1000);
  });

  it('extracts full trace ID and span ID from W3C traceparent', () => {
    const tp = createTraceparent();
    const full = extractFullTraceId(tp);
    const span = extractSpanId(tp);
    expect(full).toMatch(/^[0-9a-f]{32}$/);
    expect(span).toMatch(/^[0-9a-f]{16}$/);
    expect(extractTraceId(tp)).toBe(full.slice(0, 8));
    expect(extractFullTraceId('invalid')).toBe('');
    expect(extractSpanId('invalid')).toBe('');
  });
});
