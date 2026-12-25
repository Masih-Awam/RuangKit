import { describe, it, expect } from 'vitest';
import { openSqliteDatabase } from '../../../../server/infrastructure/SqliteDatabase.ts';
import {
  SqliteUserRepository,
  SqliteSessionRepository,
  SqliteWorkspaceRepository,
  SqliteCloudMqttRepository,
  SqliteCoreRepository,
} from '../../../../server/infrastructure/repositories.ts';
import { createInitialAppState } from '../../../../server/domain/workspaceFactory.ts';

describe('server/infrastructure/repositories', () => {
  it('covers User, Session, Workspace, CloudMqtt, and Core repositories including edge/corrupt branches', () => {
    const db = openSqliteDatabase(':memory:');
    const userRepo = new SqliteUserRepository(db);
    const sessRepo = new SqliteSessionRepository(db);
    const wsRepo = new SqliteWorkspaceRepository(db);
    const mqttRepo = new SqliteCloudMqttRepository(db);
    const coreRepo = new SqliteCoreRepository(db);

    expect(userRepo.findByEmail('none@x.io')).toBeUndefined();
    expect(userRepo.findById('none')).toBeUndefined();

    userRepo.save({
      id: 'u1',
      name: 'U1',
      email: 'U1@X.IO',
      passwordHash: 'a:b',
      role: 'Administrator',
    });
    userRepo.save({
      id: 'corrupt',
      name: 'C',
      email: 'c@x.io',
      passwordHash: 'a:b',
      role: 'Member',
    });
    expect(userRepo.findByEmail('u1@x.io')?.id).toBe('u1');
    expect(userRepo.findById('u1')?.email).toBe('u1@x.io');

    sessRepo.save({ tokenHash: 'h1', userId: 'u1', createdAt: 1, expiresAt: 100 });
    expect(sessRepo.findByTokenHash('h1')?.userId).toBe('u1');
    sessRepo.deleteExpired(200);
    expect(sessRepo.findByTokenHash('h1')).toBeUndefined();

    expect(wsRepo.get('u1')).toBeUndefined();
    const state = createInitialAppState({ name: 'Test', email: 't@x.io' });
    wsRepo.set('u1', state);
    expect(wsRepo.get('u1')?.activeHomeId).toBe('home-main');
    db.prepare(
      "INSERT INTO workspaces (user_id, state_json, updated_at) VALUES ('corrupt', '{bad', '2026')"
    ).run();
    expect(wsRepo.get('corrupt')).toBeUndefined();
    expect(wsRepo.entries()).toHaveLength(1);

    expect(mqttRepo.get()).toBeUndefined();
    mqttRepo.save({
      brokerUrl: ' mqtts://b.test ',
      username: 'u',
      password: 'p',
      clientGroup: 'grp',
      useSharedSub: true,
      updatedAt: '',
    });
    expect(mqttRepo.get()?.useSharedSub).toBe(true);
    mqttRepo.save({
      brokerUrl: 'mqtt://b2.test',
      username: '',
      password: '',
      clientGroup: 'grp2',
      useSharedSub: false,
      updatedAt: '2026',
    });
    const gotMqtt = mqttRepo.get()!;
    expect(gotMqtt.username).toBe('');
    expect(gotMqtt.password).toBe('');
    expect(gotMqtt.useSharedSub).toBe(false);
    mqttRepo.clear();
    expect(mqttRepo.get()).toBeUndefined();

    expect(coreRepo.findById('missing')).toBeUndefined();
    expect(coreRepo.delete('missing')).toBe(false);
    coreRepo.upsert({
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
    coreRepo.upsert({
      id: 'c2',
      name: 'C2',
      url: '',
      token: '',
      coreKey: 'key2',
      transportMode: 'cloud-mqtt',
      createdAt: '2026-01-02',
      updatedAt: '2026-01-02',
    });
    coreRepo.upsert({
      id: 'c3',
      name: 'C3',
      url: 'https://c3.test',
      token: 'tok3',
      coreKey: 'key3',
      transportMode: 'hybrid',
      createdAt: '2026-01-03',
      updatedAt: '2026-01-03',
    });
    expect(coreRepo.list()).toHaveLength(3);
    expect(coreRepo.listByOwner('owner-a').map((core) => core.id)).toEqual(['c1']);
    expect(coreRepo.findByIdForOwner('c1', 'owner-b')).toBeUndefined();
    expect(coreRepo.findByIdForOwner('c1', 'owner-a')?.ownerId).toBe('owner-a');
    expect(coreRepo.findById('c1')?.transportMode).toBe('http');
    expect(coreRepo.findById('c2')?.transportMode).toBe('cloud-mqtt');
    expect(coreRepo.findById('c3')?.transportMode).toBe('hybrid');

    coreRepo.appendLog('c1', {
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
    coreRepo.appendLog('c2', {
      id: 'log-explicit',
      coreId: 'c2',
      timestamp: '2026-01-01T00:00:02Z',
      level: 'warn',
      module: 'tuya-local',
      deviceId: 'dev1',
      message: 'msg2',
      traceparent: '00-abc',
    });
    expect(coreRepo.listLogs('c2', 10)[0].deviceId).toBe('dev1');
    expect(coreRepo.listLogs(undefined, 10)).toHaveLength(2);
    for (let i = 0; i < 375; i += 1) {
      coreRepo.appendLog('c1', {
        id: `prune-${i}`,
        coreId: 'c1',
        timestamp: `2026-01-02T00:${String(Math.floor(i / 60)).padStart(2, '0')}:${String(i % 60).padStart(2, '0')}Z`,
        level: 'info',
        module: 'system',
        message: 'retention check',
      });
    }
    expect(coreRepo.listLogs(undefined, 1000)).toHaveLength(300);
    coreRepo.clearLogs('c1');
    expect(coreRepo.listLogs()).toHaveLength(0);
    coreRepo.clearLogs();
    expect(coreRepo.listLogs()).toHaveLength(0);
    expect(coreRepo.delete('c1')).toBe(true);
    db.close();
  });
});
