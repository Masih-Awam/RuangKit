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

describe('server/application/WorkspaceUseCases - concurrency', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('serializes concurrent network and profile mutations for one user', async () => {
    const core = makeMockCoreClient();
    const { uc, wsRepo, userRepo, db } = setupWorkspace([core]);
    uc.getOrCreateWorkspace('u1');
    let releasePublish!: () => void;
    vi.mocked(core.publishMqtt).mockImplementation(
      () => new Promise<void>((resolve) => { releasePublish = resolve; })
    );

    const publish = uc.executeCommand('u1', 'mqtt:publish', {
      topic: 'sensors/allowed',
      payload: { state: true },
    });
    const profileUpdate = uc.executeCommand('u1', 'profile:update', { name: 'Updated Name' });
    const coreLog = uc.handleCoreLog('core-1', {
      id: 'queued-core-log',
      timestamp: '2026-01-01T00:00:01Z',
      level: 'info',
      module: 'system',
      message: 'arrived during publish',
    });
    await Promise.resolve();
    expect(wsRepo.get('u1')?.profile.name).not.toBe('Updated Name');
    releasePublish();
    await Promise.all([publish, profileUpdate, coreLog]);
    expect(wsRepo.get('u1')?.profile.name).toBe('Updated Name');
    expect(await userRepo.findById('u1')?.name).toBe('Updated Name');
    expect(wsRepo.get('u1')?.activityLogs).toHaveLength(1);
    expect(wsRepo.get('u1')?.coreLogs.some((entry) => entry.id === 'queued-core-log')).toBe(true);
    db.close();
  });

  it('counts devices with prototype-like Core IDs through a Map', async () => {
    const { uc, wsRepo, registry, db } = setupWorkspace([makeMockCoreClient()]);
    const state = uc.getOrCreateWorkspace('u1');
    wsRepo.set('u1', {
      ...state,
      devices: [{ ...state.devices[0]!, coreId: '__proto__' }],
    });
    uc.getOrCreateWorkspace('u1');
    const counts = vi.mocked(registry.listNodesForOwner!).mock.calls.at(-1)?.[1];
    expect(counts).toBeInstanceOf(Map);
    expect(counts?.get('__proto__')).toBe(1);
    db.close();
  });

  it('bounds pending per-user mutation work with a retryable 429', async () => {
    const core = makeMockCoreClient();
    const { uc, db } = setupWorkspace([core]);
    let releasePublish!: () => void;
    vi.mocked(core.publishMqtt).mockImplementation(
      () => new Promise<void>((resolve) => { releasePublish = resolve; })
    );
    const active = uc.executeCommand('u1', 'mqtt:publish', {
      topic: 'sensors/allowed', payload: { state: true },
    });
    const queued = Array.from({ length: 99 }, (_, index) =>
      uc.executeCommand('u1', 'profile:update', { name: `Queued User ${index}` })
    );
    await expect(uc.executeCommand('u1', 'profile:update', { name: 'Overflow User' }))
      .rejects.toMatchObject({ status: 429, slug: 'workspace-busy' });
    releasePublish();
    await Promise.all([active, ...queued]);
    db.close();
  });
});
