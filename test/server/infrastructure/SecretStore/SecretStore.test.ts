import { describe, expect, it, vi } from 'vitest';
import { openSqliteDatabase } from '../../../../server/infrastructure/SqliteDatabase.ts';
import { SecretStore } from '../../../../server/infrastructure/SecretStore.ts';

describe('server/infrastructure/SecretStore', () => {
  it('encrypts secrets with versioned AES-GCM, migrates plaintext rows, and fails closed on tampering or wrong key', () => {
    const key = Buffer.alloc(32, 11).toString('base64');
    const store = new SecretStore(key);
    const encrypted = store.encrypt('core-secret-token');
    expect(encrypted).toMatch(/^rksec:v1:/);
    expect(encrypted).not.toContain('core-secret-token');
    expect(store.decrypt(encrypted)).toBe('core-secret-token');
    expect(() => new SecretStore(Buffer.alloc(32, 12).toString('base64')).decrypt(encrypted)).toThrow();
    expect(() => store.decrypt(`${encrypted}bad`)).toThrow();

    const db = openSqliteDatabase(':memory:');
    db.prepare("INSERT INTO core_nodes (id, owner_id, name, url, token, core_key, transport_mode, created_at, updated_at) VALUES ('core-1','u1','Core','https://core.test','legacy-token','k1','http','now','now')").run();
    store.migrateColumn(db, 'core_nodes', 'token');
    const persisted = db.prepare("SELECT token FROM core_nodes WHERE id = 'core-1'").get() as { token: string };
    expect(persisted.token).toMatch(/^rksec:v1:/);
    expect(store.decrypt(persisted.token)).toBe('legacy-token');
    db.close();
  });

  it('requires an explicit key in production', () => {
    vi.stubEnv('NODE_ENV', 'production');
    vi.stubEnv('RUANGKIT_SECRET_KEY', '');
    expect(() => new SecretStore()).toThrow('RUANGKIT_SECRET_KEY must be configured in production.');
    vi.unstubAllEnvs();
  });
});
