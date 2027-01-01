import { describe, it, expect, vi, afterEach } from 'vitest';
import { openSqliteDatabase } from '../../../src/infrastructure/SqliteDatabase.ts';
import {
  SqliteUserRepository,
  SqliteWorkspaceRepository,
} from '../../../src/infrastructure/repositories.ts';
import { WorkspaceUseCases } from '../../../src/features/workspace/WorkspaceUseCases.ts';
import {
  DEFAULT_MQTT_STATUS,
  DEFAULT_TUYA_STATUS,
} from '../../../src/domain/workspaceFactory.ts';
import type {
  CoreStateSnapshot,
  ICloudMqttBridge,
  ICoreRegistry,
  IRealtimeHub,
  IRuangKitCoreClient,
} from '../../../src/domain/ports.ts';
import type { AppState, CoreNode } from '@ruangkit/contracts';
import { createTraceparent } from '@ruangkit/contracts';
import {
  makeBridge,
  makeMockCoreClient,
  makeRegistry,
  setupWorkspace,
} from '../../helpers/workspaceUseCases.ts';

describe('server/application/WorkspaceUseCases - access', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('keeps Core data out of Member workspaces and rejects their infrastructure commands', async () => {
    const { uc, userRepo, db } = setupWorkspace();
    await userRepo.save({
      id: 'member-1',
      name: 'Member',
      email: 'member@ruangkit.io',
      passwordHash: 'x:y',
      role: 'Member',
    });
    const state = await uc.getOrCreateWorkspace('member-1');
    expect(state.cores).toEqual([]);
    expect(state.coreLogs).toEqual([]);
    await expect(uc.executeCommand('owner-1', 'core:remove', { coreId: 'core-1' }, undefined, 'member-1')).rejects.toMatchObject({
      status: 403,
      slug: 'forbidden',
    });
    await uc.handleCoreLog('core-1', {
      id: 'private-core-log',
      timestamp: '2026-01-01T00:00:00Z',
      level: 'info',
      module: 'system',
      message: 'private',
    });
    expect((await uc.getOrCreateWorkspace('member-1')).coreLogs).toEqual([]);
    db.close();
  });

  it('uses persisted user identity when a Member changes their profile email to an Admin email', async () => {
    const { uc, userRepo, wsRepo, db } = setupWorkspace();
    await userRepo.save({
      id: 'member-1',
      name: 'Member',
      email: 'member@ruangkit.io',
      passwordHash: 'x:y',
      role: 'Member',
    });
    const state = await uc.getOrCreateWorkspace('member-1');
    await wsRepo.set('member-1', {
      ...state,
      profile: { ...state.profile, email: 'raka@ruangkit.io' },
      coreLogs: [{
        id: 'forged-admin-log',
        timestamp: '2026-01-01T00:00:00Z',
        level: 'info',
        module: 'system',
        message: 'must stay private',
        coreId: 'core-1',
      }],
      cloudMqtt: { ...state.cloudMqtt, brokerUrl: 'mqtts://private.example' },
    });

    const refreshed = await uc.getOrCreateWorkspace('member-1');
    expect(refreshed.cores).toEqual([]);
    expect(refreshed.coreLogs).toEqual([]);
    expect(refreshed.cloudMqtt.brokerUrl).not.toBe('mqtts://private.example');
    db.close();
  });

  it('skips malformed legacy persisted automation rules in Cloud and local MQTT telemetry', async () => {
    const { uc, wsRepo, db } = setupWorkspace();
    const initial = await uc.getOrCreateWorkspace('u1');
    const malformed = { id: 'legacy-broken', name: 'broken', enabled: true };
    await wsRepo.set('u1', {
      ...initial,
      automations: [malformed as unknown as AppState['automations'][number]],
    });

    await expect(uc.handleIncomingMqttPacket('core-1', {
      topic: 'gw/fan/data',
      payloadText: '{"state":true}',
      receivedAtIso: '2026-01-01T00:00:00Z',
    })).resolves.toBeUndefined();
    await expect(uc.handleCloudTelemetryBatch('core_one', {
      coreKey: 'core_one',
      sentAtIso: '2026-01-01T00:00:01Z',
      packets: [{
        kind: 'mqtt',
        topic: 'gw/fan/data',
        payloadText: '{"state":false}',
        receivedAtIso: '2026-01-01T00:00:02Z',
      }],
    })).resolves.toBeUndefined();
    expect((await wsRepo.get('u1'))?.automations).toEqual([malformed]);
    db.close();
  });

  it('isolates Core nodes between Administrator accounts', async () => {
    const { uc, userRepo, registry, db } = setupWorkspace();
    await userRepo.save({
      id: 'admin-2',
      name: 'Second Admin',
      email: 'admin2@ruangkit.io',
      passwordHash: 'x:y',
      role: 'Administrator',
    });
    expect((await uc.getOrCreateWorkspace('admin-2')).cores).toEqual([]);
    await expect(uc.executeCommand('admin-2', 'core:remove', { coreId: 'core-1' })).rejects.toMatchObject({
      status: 404,
      slug: 'core-not-found',
    });
    await uc.handleCoreLog('core-1', {
      id: 'owner-only-log',
      timestamp: '2026-01-01T00:00:00Z',
      level: 'info',
      module: 'system',
      message: 'owner only',
    });
    expect((await uc.getOrCreateWorkspace('admin-2')).coreLogs).toEqual([]);
    expect(registry.removeCore).not.toHaveBeenCalled();
    db.close();
  });

  it('prevents an Administrator from reconfiguring another account’s Cloud MQTT broker', async () => {
    const { uc, userRepo, bridge, db } = setupWorkspace();
    await userRepo.save({
      id: 'admin-2',
      name: 'Second Admin',
      email: 'admin2@ruangkit.io',
      passwordHash: 'x:y',
      role: 'Administrator',
    });
    vi.spyOn(bridge!, 'getPersistedConfig').mockReturnValue({
      ownerId: 'u1',
      brokerUrl: 'mqtts://owned.example',
      username: 'u',
      password: 'p',
      clientGroup: 'group',
      useSharedSub: true,
      updatedAt: '2026-01-01',
    });
    await expect(
      uc.executeCommand('admin-2', 'cloud-mqtt:configure', { brokerUrl: 'mqtts://other.example' })
    ).rejects.toMatchObject({ status: 403, slug: 'forbidden' });
    expect(bridge?.configure).not.toHaveBeenCalled();
    db.close();
  });

  it('rejects malformed automation rules before they can be persisted', async () => {
    const { uc, wsRepo, db } = setupWorkspace();
    await uc.getOrCreateWorkspace('u1');
    await expect(
      uc.executeCommand('u1', 'automation:add', { name: 'missing trigger', enabled: true })
    ).rejects.toMatchObject({ status: 422, slug: 'validation-error' });
    expect((await wsRepo.get('u1'))?.automations.some((rule) => rule.name === 'missing trigger')).toBe(false);
    db.close();
  });
});
