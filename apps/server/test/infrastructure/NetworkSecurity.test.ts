import { describe, expect, it } from 'vitest';
import { hasUnsafeJsonShape } from '../../src/app/http.ts';
import { loadServerEnv, validateBrokerUrl, validateCoreUrl } from '../../src/infrastructure/envConfig.ts';
import { redactDatabaseUrl, resolvePostgresConfig } from '../../src/infrastructure/PostgresConfig.ts';
import { PostgresDatabase } from '../../src/infrastructure/PostgresDatabase.ts';

describe('server/infrastructure/NetworkSecurity', () => {
  it('redacts userinfo and query parameters in database URLs', () => {
    const redacted = redactDatabaseUrl('postgresql://admin:s3cret@db.internal:5432/ruangkit?sslpassword=topsecret&sslmode=verify-full');
    expect(redacted).not.toContain('s3cret');
    expect(redacted).not.toContain('topsecret');
    expect(redacted).toContain('sslpassword=***');
  });

  it('enforces single TLS config source and passes effective Pool ssl config', async () => {
    const cfg = resolvePostgresConfig({
      DATABASE_URL: 'postgresql://u:p@db.example.com:5432/app',
      PG_SSL_MODE: 'require',
    });
    expect(cfg.ssl).toEqual({ rejectUnauthorized: true });
    const db = new PostgresDatabase(cfg);
    const pool = (db as unknown as { pool: { options: { ssl: unknown } } }).pool;
    expect(pool.options.ssl).toEqual({ rejectUnauthorized: true });
    await db.close();

    for (const param of ['sslmode=disable', 'sslcert=/tmp/c', 'sslkey=/tmp/k', 'sslrootcert=/tmp/ca', 'ssl=true']) {
      expect(() =>
        resolvePostgresConfig({
          DATABASE_URL: `postgresql://u:p@db.example.com:5432/app?${param}`,
          PG_SSL_MODE: 'require',
        })
      ).toThrow(/must not set/);
    }
  });

  it('rejects oversized URLs and wildcard TRUSTED_PROXY', () => {
    const longHost = `https://${'a'.repeat(2050)}.example.com`;
    expect(validateCoreUrl(longHost).ok).toBe(false);
    expect(validateBrokerUrl(`mqtts://${'a'.repeat(2050)}.example.com`).ok).toBe(false);

    const prev = process.env.TRUSTED_PROXY;
    try {
      process.env.TRUSTED_PROXY = '*';
      expect(() => loadServerEnv()).toThrow(/TRUSTED_PROXY/);
      process.env.TRUSTED_PROXY = 'loopback';
      expect(loadServerEnv().trustedProxy).toBe('loopback');
    } finally {
      if (prev === undefined) delete process.env.TRUSTED_PROXY;
      else process.env.TRUSTED_PROXY = prev;
    }
  });

  it('rejects prototype pollution keys and excessive JSON nesting', () => {
    const protoObj = JSON.parse('{"__proto__": {"admin": true}}');
    expect(hasUnsafeJsonShape(protoObj)).toBe(true);
    expect(hasUnsafeJsonShape({ constructor: {} })).toBe(true);
    expect(hasUnsafeJsonShape({ prototype: {} })).toBe(true);

    let deep: Record<string, unknown> = { ok: true };
    for (let i = 0; i < 30; i += 1) deep = { nested: deep };
    expect(hasUnsafeJsonShape(deep)).toBe(true);

    expect(hasUnsafeJsonShape({ deviceId: 'dev-1', dps: { '1': true } })).toBe(false);
  });
});
