import { describe, expect, it } from 'vitest';
import {
  extractErrorDetails,
  sanitizeDiagnosticText,
  sanitizeMetadata,
} from '../../../src/infrastructure/observability/redaction.ts';

describe('observability redaction', () => {
  it('redacts bearer tokens, JWTs, URL credentials, rksec keys, PEM keys, and query secrets', () => {
    const raw = [
      'Authorization: Bearer secret-token-12345',
      'jwt=eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiJ1MSJ9.signature12345',
      'postgres://ruangkit:super_secret_pw@127.0.0.1:5432/ruangkit',
      'mqtts://user1:mqtt_pass@broker.example.com:8883/topic',
      'rksec:v1:abc123:def456:ghi789',
      'https://api.example.com/cb?code=oauth_code_1&state=ok',
      '{"clientSecret":"tuya_secret","localKey":"lan_key_99"}',
      '-----BEGIN PRIVATE KEY-----\nMIIEvQIBADANBgkqhkiG\n-----END PRIVATE KEY-----',
    ].join(' | ');

    const clean = sanitizeDiagnosticText(raw, 2000);
    expect(clean).not.toContain('secret-token-12345');
    expect(clean).not.toContain('signature12345');
    expect(clean).not.toContain('super_secret_pw');
    expect(clean).not.toContain('mqtt_pass');
    expect(clean).not.toContain('abc123:def456');
    expect(clean).not.toContain('oauth_code_1');
    expect(clean).not.toContain('tuya_secret');
    expect(clean).not.toContain('lan_key_99');
    expect(clean).not.toContain('MIIEvQIBADANBgkqhkiG');
    expect(clean).toContain('Authorization: [REDACTED]');
    expect(clean).toContain('[REDACTED_JWT]');
    expect(clean).toContain('postgres://***:***@');
    expect(clean).toContain('rksec:v1:[REDACTED]');
    expect(clean).toContain('[REDACTED_PRIVATE_KEY]');
  });

  it('extracts bounded sanitized cause chains and handles circular causes safely', () => {
    const root = new Error('DB connection failed: postgres://admin:pw123@db:5432/app');
    const mid = new Error('Repository query failed', { cause: root });
    const top = new TypeError('Request handler crashed', { cause: mid });
    (root as Error & { cause?: unknown }).cause = top; // circular!

    const details = extractErrorDetails(top);
    expect(details.errorType).toBe('TypeError');
    expect(details.message).toBe('Request handler crashed');
    expect(details.causeChain).toHaveLength(3);
    expect(details.causeChain[0]).toEqual({ type: 'Error', message: 'Repository query failed' });
    expect(details.causeChain[1].message).toContain('postgres://***:***@');
    expect(details.causeChain[1].message).not.toContain('pw123');
    expect(details.causeChain[2]).toEqual({ type: 'CircularCause', message: '[Circular]' });
  });

  it('allowlists and sanitizes metadata while dropping nested objects', () => {
    const meta = sanitizeMetadata({
      route: '/api/devices',
      status: 500,
      password: 'plain-password',
      nested: { a: 1 },
      token: 'tok-123',
      validBool: true,
    });
    expect(meta).toEqual({
      route: '/api/devices',
      status: 500,
      password: '[REDACTED]',
      token: '[REDACTED]',
      validBool: true,
    });
  });
});
