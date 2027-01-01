import { describe, it, expect } from 'vitest';
import { openSqliteDatabase } from '../../src/infrastructure/SqliteDatabase.ts';
import {
  SqliteUserRepository,
  SqliteSessionRepository,
  SqliteWorkspaceRepository,
  SqliteCloudMqttRepository,
  SqliteCoreRepository,
} from '../../src/infrastructure/repositories.ts';
import { createInitialAppState } from '../../src/domain/workspaceFactory.ts';

describe('server/infrastructure/repositories', () => {
  it('covers User, Session, Workspace, CloudMqtt, and Core repositories including edge/corrupt branches', async () => {
    const db = openSqliteDatabase(':memory:');
    const userRepo = new SqliteUserRepository(db);
    const sessRepo = new SqliteSessionRepository(db);
    const wsRepo = new SqliteWorkspaceRepository(db);
    const mqttRepo = new SqliteCloudMqttRepository(db);
    const coreRepo = new SqliteCoreRepository(db);

    expect(await userRepo.findByEmail('none@x.io')).toBeUndefined();
    expect(await userRepo.findById('none')).toBeUndefined();

    await userRepo.save({
      id: 'u1',
      name: 'U1',
      email: 'U1@X.IO',
      passwordHash: 'a:b',
      role: 'Administrator',
    });
    await userRepo.save({
      id: 'corrupt',
      name: 'C',
      email: 'c@x.io',
      passwordHash: 'a:b',
      role: 'Member',
    });
    expect((await userRepo.findByEmail('u1@x.io'))?.id).toBe('u1');
    expect((await userRepo.findById('u1'))?.email).toBe('u1@x.io');

    await sessRepo.save({ tokenHash: 'h1', userId: 'u1', createdAt: 1, expiresAt: 100 });
    expect((await sessRepo.findByTokenHash('h1'))?.userId).toBe('u1');
    await sessRepo.deleteExpired(200);
    expect(await sessRepo.findByTokenHash('h1')).toBeUndefined();

    expect(await wsRepo.get('u1')).toBeUndefined();
    const state = createInitialAppState({ name: 'Test', email: 't@x.io' });
    await wsRepo.set('u1', state);
    expect((await wsRepo.get('u1'))?.activeHomeId).toBe('home-main');
    db.prepare(
      "INSERT INTO workspaces (user_id, state_json, updated_at) VALUES ('corrupt', '{bad', '2026')"
    ).run();
    await expect(wsRepo.get('corrupt')).rejects.toThrow(/corrupt/);
    expect(await wsRepo.entries()).toHaveLength(1);

    expect(await mqttRepo.get()).toBeUndefined();
    await mqttRepo.save({
      brokerUrl: ' mqtts://b.test ',
      username: 'u',
      password: 'p',
      clientGroup: 'grp',
      useSharedSub: true,
      updatedAt: '',
    });
    expect((await mqttRepo.get())?.useSharedSub).toBe(true);
    await mqttRepo.save({
      brokerUrl: 'mqtt://b2.test',
      username: '',
      password: '',
      clientGroup: 'grp2',
      useSharedSub: false,
      updatedAt: '2026',
    });
    const gotMqtt = (await mqttRepo.get())!;
    expect(gotMqtt.username).toBe('');
    expect(gotMqtt.password).toBe('');
    expect(gotMqtt.useSharedSub).toBe(false);
    await mqttRepo.clear();
    expect(await mqttRepo.get()).toBeUndefined();

    expect(await coreRepo.findById('missing')).toBeUndefined();
    expect(await coreRepo.delete('missing')).toBe(false);
    await coreRepo.upsert({
      id: 'c1',
      ownerId: 'owner-a',
      name: 'C1',
      url: 'https://c1.test',
      token: 'tok',
      coreKey: '',
      transportMode: '' as unknown as 'http',
      createdAt: '2026-01-01',
      updatedAt: '2026-01-01',
    });
    await coreRepo.upsert({
      id: 'c2',
      name: 'C2',
      url: '',
      token: '',
      coreKey: 'key2',
      transportMode: 'cloud-mqtt',
      createdAt: '2026-01-02',
      updatedAt: '2026-01-02',
    });
    await coreRepo.upsert({
      id: 'c3',
      name: 'C3',
      url: 'https://c3.test',
      token: 'tok3',
      coreKey: 'key3',
      transportMode: 'hybrid',
      createdAt: '2026-01-03',
      updatedAt: '2026-01-03',
    });
    expect(await coreRepo.list()).toHaveLength(3);
    expect((await coreRepo.listByOwner('owner-a')).map((core) => core.id)).toEqual(['c1']);
    expect(await coreRepo.findByIdForOwner('c1', 'owner-b')).toBeUndefined();
    expect((await coreRepo.findByIdForOwner('c1', 'owner-a'))?.ownerId).toBe('owner-a');
    expect((await coreRepo.findById('c1'))?.transportMode).toBe('http');
    expect((await coreRepo.findById('c2'))?.transportMode).toBe('cloud-mqtt');
    expect((await coreRepo.findById('c3'))?.transportMode).toBe('hybrid');

    await coreRepo.appendLog('c1', {
      id: '',
      coreId: 'c1',
      timestamp: '2026-01-01T00:00:01Z',
      level: 'info',
      module: 'system',
      message: 'msg1',
    });
    expect(
      (db.prepare("SELECT owner_id FROM core_logs WHERE core_id = 'c1'").get() as { owner_id: string }).owner_id
    ).toBe('owner-a');
    await coreRepo.appendLog('c2', {
      id: 'log-explicit',
      coreId: 'c2',
      timestamp: '2026-01-01T00:00:02Z',
      level: 'warn',
      module: 'tuya-local',
      deviceId: 'dev1',
      message: 'msg2',
      traceparent: '00-abc',
    });
    expect((await coreRepo.listLogs('c2', 10))[0]?.deviceId).toBe('dev1');
    expect(await coreRepo.listLogs(undefined, 10)).toHaveLength(2);
    for (let i = 0; i < 375; i += 1) {
      await coreRepo.appendLog('c1', {
        id: `prune-${i}`,
        coreId: 'c1',
        timestamp: `2026-01-02T00:${String(Math.floor(i / 60)).padStart(2, '0')}:${String(i % 60).padStart(2, '0')}Z`,
        level: 'info',
        module: 'system',
        message: 'retention check',
      });
    }
    expect(await coreRepo.listLogs(undefined, 1000)).toHaveLength(300);
    await coreRepo.clearLogs('c1');
    expect(await coreRepo.listLogs()).toHaveLength(0);
    await coreRepo.clearLogs();
    expect(await coreRepo.listLogs()).toHaveLength(0);
    expect(await coreRepo.delete('c1')).toBe(true);
    db.close();
  });
});
