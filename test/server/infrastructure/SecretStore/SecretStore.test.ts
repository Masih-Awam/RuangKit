import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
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
    expect(() => new SecretStore()).toThrow('RUANGKIT_SECRET_KEY must be configured to persist secrets.');
    vi.unstubAllEnvs();
  });

  it('decrypts persisted data after a service restart only with the same configured key', () => {
    const originalKey = process.env.RUANGKIT_SECRET_KEY;
    const stableKey = Buffer.alloc(32, 17).toString('base64');
    const dbPath = path.join(os.tmpdir(), `rk-secret-restart-${crypto.randomUUID()}.db`);
    try {
      process.env.RUANGKIT_SECRET_KEY = stableKey;
      const db = openSqliteDatabase(dbPath);
      db.prepare("INSERT INTO core_nodes (id, owner_id, name, url, token, core_key, transport_mode, created_at, updated_at) VALUES ('core-1','u1','Core','https://core.test','persist-me','k1','http','now','now')").run();
      new SecretStore().migrateColumn(db, 'core_nodes', 'token');
      const stored = (db.prepare("SELECT token FROM core_nodes WHERE id = 'core-1'").get() as { token: string }).token;
      db.close();

      // A newly constructed service instance represents a process restart.
      process.env.RUANGKIT_SECRET_KEY = stableKey;
      const restartedDb = openSqliteDatabase(dbPath);
      const persisted = (restartedDb.prepare("SELECT token FROM core_nodes WHERE id = 'core-1'").get() as { token: string }).token;
      expect(persisted).toBe(stored);
      expect(new SecretStore().decrypt(stored)).toBe('persist-me');
      process.env.RUANGKIT_SECRET_KEY = Buffer.alloc(32, 18).toString('base64');
      expect(() => new SecretStore().decrypt(stored)).toThrow();
      process.env.RUANGKIT_SECRET_KEY = '';
      expect(() => new SecretStore()).toThrow('RUANGKIT_SECRET_KEY must be configured to persist secrets.');
      restartedDb.close();
    } finally {
      if (originalKey === undefined) delete process.env.RUANGKIT_SECRET_KEY;
      else process.env.RUANGKIT_SECRET_KEY = originalKey;
      fs.rmSync(dbPath, { force: true });
      fs.rmSync(`${dbPath}-wal`, { force: true });
      fs.rmSync(`${dbPath}-shm`, { force: true });
    }
  });
});
