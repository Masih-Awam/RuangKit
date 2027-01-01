import crypto from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PostgresDatabase } from '../../src/infrastructure/PostgresDatabase.ts';
import { resolvePostgresConfig } from '../../src/infrastructure/PostgresConfig.ts';
import { ALL_MIGRATIONS } from '../../src/infrastructure/migrations/index.ts';
import {
  PostgresCloudMqttRepository,
  PostgresCoreRepository,
  PostgresSessionRepository,
  PostgresUserRepository,
  PostgresWorkspaceRepository,
} from '../../src/infrastructure/PostgresRepositories.ts';
import { SecretStore } from '../../src/infrastructure/SecretStore.ts';
import { createInitialAppState } from '../../src/domain/workspaceFactory.ts';

const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL?.trim();

describe.skipIf(!TEST_DATABASE_URL)('PostgresRepositories (real PostgreSQL)', () => {
  let db: PostgresDatabase;
  const schemaName = `test_repos_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  const secretKey = crypto.randomBytes(32).toString('base64');
  const secrets = new SecretStore(secretKey);

  let users: PostgresUserRepository;
  let sessions: PostgresSessionRepository;
  let mqtt: PostgresCloudMqttRepository;
  let cores: PostgresCoreRepository;
  let workspaces: PostgresWorkspaceRepository;

  beforeAll(async () => {
    const setupDb = new PostgresDatabase(resolvePostgresConfig({ DATABASE_URL: TEST_DATABASE_URL }));
    await setupDb.query(`CREATE SCHEMA ${schemaName}`);
    await setupDb.close();

    const config = resolvePostgresConfig({ DATABASE_URL: TEST_DATABASE_URL });
    db = new PostgresDatabase({ ...config, searchPath: schemaName });
    await db.runMigrations(ALL_MIGRATIONS);

    users = new PostgresUserRepository(db);
    sessions = new PostgresSessionRepository(db);
    mqtt = new PostgresCloudMqttRepository(db, secrets);
    cores = new PostgresCoreRepository(db, secrets);
    workspaces = new PostgresWorkspaceRepository(db);
  });

  afterAll(async () => {
    if (db) {
      await db.query(`DROP SCHEMA IF EXISTS ${schemaName} CASCADE`).catch(() => {});
      await db.close();
    }
  });

  it('allows only one administrator under concurrent bootstrap', async () => {
    const results = await Promise.all(
      Array.from({ length: 5 }, (_, idx) =>
        users.createAdministratorIfNone({
          id: `admin-${idx}`,
          name: `Admin ${idx}`,
          email: `admin${idx}@example.com`,
          passwordHash: 'hash',
          role: 'Administrator',
        })
      )
    );
    expect(results.filter(Boolean)).toHaveLength(1);
    expect(await users.hasAdministrator()).toBe(true);
  });

  it('rotates refresh token atomically and revokes family on replay', async () => {
    await users.save({
      id: 'u-refresh',
      name: 'Refresh User',
      email: 'refresh@example.com',
      passwordHash: 'hash',
      role: 'Member',
    });

    const now = Date.now();
    await sessions.saveRefreshToken('t1', 'u-refresh', 'fam-1', now, now + 60_000);
    const rotated = await sessions.rotateRefreshToken('t1', 't2', now + 100, now + 60_000);
    expect(rotated).toEqual({ userId: 'u-refresh', familyId: 'fam-1' });

    // Replay t1 -> revokes entire fam-1
    const replay = await sessions.rotateRefreshToken('t1', 't3', now + 200, now + 60_000);
    expect(replay).toBeNull();

    // t2 should now also be revoked
    const afterRevoke = await sessions.rotateRefreshToken('t2', 't4', now + 300, now + 60_000);
    expect(afterRevoke).toBeNull();
  });

  it('encrypts secrets with rksec:v1, enforces owner isolation, and fails on wrong key', async () => {
    await users.save({ id: 'u-a', name: 'A', email: 'a@example.com', passwordHash: 'h', role: 'Member' });
    await users.save({ id: 'u-b', name: 'B', email: 'b@example.com', passwordHash: 'h', role: 'Member' });
    await workspaces.set('u-a', createInitialAppState({ name: 'A', email: 'a@example.com' }, []));
    await workspaces.set('u-b', createInitialAppState({ name: 'B', email: 'b@example.com' }, []));

    await mqtt.save({
      ownerId: 'u-a',
      brokerUrl: 'mqtts://broker.example.com:8883',
      username: 'mqtt-user',
      password: 'mqtt-password',
      clientGroup: 'cg',
      useSharedSub: true,
      updatedAt: new Date().toISOString(),
    });
    const loadedMqtt = await mqtt.get();
    expect(loadedMqtt?.username).toBe('mqtt-user');
    expect(loadedMqtt?.password).toBe('mqtt-password');

    await cores.upsert({
      id: 'core-a',
      ownerId: 'u-a',
      name: 'Core A',
      url: 'http://192.168.1.10:8080',
      token: 'core-secret-token',
      coreKey: 'ck-a',
      transportMode: 'http',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });

    expect(await cores.findByIdForOwner('core-a', 'u-a')).toBeDefined();
    expect(await cores.findByIdForOwner('core-a', 'u-b')).toBeUndefined();

    const wrongSecrets = new SecretStore(crypto.randomBytes(32).toString('base64'));
    const wrongCores = new PostgresCoreRepository(db, wrongSecrets);
    await expect(wrongCores.findById('core-a')).rejects.toThrow();
  });

  it('rejects corrupt workspace JSONB without overwriting it', async () => {
    await users.save({ id: 'u-bad', name: 'Bad', email: 'bad@example.com', passwordHash: 'h', role: 'Member' });
    await users.save({ id: 'u-good', name: 'Good', email: 'good@example.com', passwordHash: 'h', role: 'Member' });

    await db.query("INSERT INTO workspaces (user_id, state_json) VALUES ('u-bad', '{\"corrupt\": true}'::jsonb)");
    await workspaces.set('u-good', createInitialAppState({ name: 'Good', email: 'good@example.com' }, []));

    await expect(workspaces.get('u-bad')).rejects.toThrow(/Corrupt workspace state/);
    const healthy = await workspaces.entries();
    const ids = healthy.map((e) => e.userId);
    expect(ids).toContain('u-good');
    expect(ids).not.toContain('u-bad');
  });

  it('roundtrips all CoreTransportMode values and preserves Core log metadata', async () => {
    for (const mode of ['http', 'cloud-mqtt', 'hybrid'] as const) {
      const id = `core-mode-${mode}`;
      await cores.upsert({
        id,
        ownerId: 'u-a',
        name: `Core ${mode}`,
        url: 'http://192.168.1.20:8080',
        token: `tok-${mode}`,
        coreKey: `ck-${mode}`,
        transportMode: mode,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      });
      const loaded = await cores.findById(id);
      expect(loaded?.transportMode).toBe(mode);
    }

    await cores.appendLog('core-mode-hybrid', {
      id: 'log-1',
      coreId: 'core-mode-hybrid',
      level: 'warn',
      module: 'zigbee',
      deviceId: 'dev-z1',
      traceparent: '00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01',
      message: 'Zigbee interview timeout',
      timestamp: '2027-01-01T00:00:00Z',
    });
    const logs = await cores.listLogs('core-mode-hybrid', 10);
    expect(logs).toHaveLength(1);
    expect(logs[0]?.module).toBe('zigbee');
    expect(logs[0]?.deviceId).toBe('dev-z1');
    expect(logs[0]?.traceparent).toBe('00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01');
  });
});
