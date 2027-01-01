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
    await uc.getOrCreateWorkspace('u1');
    let releasePublish!: () => void;
    let markPublishStarted!: () => void;
    const publishStarted = new Promise<void>((resolve) => { markPublishStarted = resolve; });
    vi.mocked(core.publishMqtt).mockImplementation(
      () => {
        markPublishStarted();
        return new Promise<void>((resolve) => { releasePublish = resolve; });
      }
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
    await publishStarted;
    expect((await wsRepo.get('u1'))?.profile.name).not.toBe('Updated Name');
    releasePublish();
    await Promise.all([publish, profileUpdate, coreLog]);
    expect((await wsRepo.get('u1'))?.profile.name).toBe('Updated Name');
    expect((await userRepo.findById('u1'))?.name).toBe('Updated Name');
    expect((await wsRepo.get('u1'))?.activityLogs).toHaveLength(1);
    expect((await wsRepo.get('u1'))?.coreLogs.some((entry) => entry.id === 'queued-core-log')).toBe(true);
    db.close();
  });

  it('counts devices with prototype-like Core IDs through a Map', async () => {
    const { uc, wsRepo, registry, db } = setupWorkspace([makeMockCoreClient()]);
    const state = await uc.getOrCreateWorkspace('u1');
    await wsRepo.set('u1', {
      ...state,
      devices: [{ ...state.devices[0]!, coreId: '__proto__' }],
    });
    await uc.getOrCreateWorkspace('u1');
    const counts = vi.mocked(registry.listNodesForOwner!).mock.calls.at(-1)?.[1];
    expect(counts).toBeInstanceOf(Map);
    expect(counts?.get('__proto__')).toBe(1);
    db.close();
  });

  it('bounds pending per-user mutation work with a retryable 429', async () => {
    const core = makeMockCoreClient();
    const { uc, db } = setupWorkspace([core]);
    let releasePublish!: () => void;
    let markPublishStarted!: () => void;
    const publishStarted = new Promise<void>((resolve) => { markPublishStarted = resolve; });
    vi.mocked(core.publishMqtt).mockImplementation(
      () => {
        markPublishStarted();
        return new Promise<void>((resolve) => { releasePublish = resolve; });
      }
    );
    const active = uc.executeCommand('u1', 'mqtt:publish', {
      topic: 'sensors/allowed', payload: { state: true },
    });
    const queued = Array.from({ length: 99 }, (_, index) =>
      uc.executeCommand('u1', 'profile:update', { name: `Queued User ${index}` })
    );
    await expect(uc.executeCommand('u1', 'profile:update', { name: 'Overflow User' }))
      .rejects.toMatchObject({ status: 429, slug: 'workspace-busy' });
    await publishStarted;
    releasePublish();
    await Promise.all([active, ...queued]);
    db.close();
  });
});
