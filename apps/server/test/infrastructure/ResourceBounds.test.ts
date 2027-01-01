import http from 'node:http';
import crypto from 'node:crypto';
import express, { type NextFunction, type Response } from 'express';
import { describe, expect, it, vi } from 'vitest';
import { registerAuthRoutes } from '../../src/features/auth/authRoutes.ts';
import { AuthUseCases } from '../../src/features/auth/AuthUseCases.ts';
import { openSqliteDatabase } from '../../src/infrastructure/SqliteDatabase.ts';
import { SqliteSessionRepository, SqliteUserRepository } from '../../src/infrastructure/repositories.ts';
import { JwksService } from '../../src/infrastructure/JwksService.ts';
import { sendProblem, type TracedRequest } from '../../src/app/http.ts';
import { createInitialAppState } from '../../src/domain/workspaceFactory.ts';
import { WorkspaceRuntimeUseCases } from '../../src/features/workspace/WorkspaceRuntimeUseCases.ts';
import type { ICoreRegistry, IWorkspaceRepository } from '../../src/domain/ports.ts';

describe('server/infrastructure/ResourceBounds', () => {
  it('rate-limits /api/auth/refresh with 429 and Retry-After', async () => {
    const db = openSqliteDatabase(':memory:');
    const auth = new AuthUseCases(new SqliteUserRepository(db), new SqliteSessionRepository(db), await JwksService.create());
    const app = express();
    app.use(express.json());
    app.use((req: TracedRequest, _res, next) => {
      req.traceparent = '00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01';
      next();
    });
    registerAuthRoutes(app, {
      auth,
      workspace: { getOrCreateWorkspace: async () => createInitialAppState({ name: 'U', email: 'u@e.com' }, [], '') },
      webSocketGateway: { revokeToken: vi.fn(), revokeUser: vi.fn() },
      publicBaseUrl: 'https://app.ruangkit.test',
    });
    app.use((err: unknown, req: TracedRequest, res: Response, _next: NextFunction) => {
      sendProblem(req, res, 500, 'Server Error', String(err), 'internal-error');
    });
    const server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as { port: number };
    try {
      let lastStatus = 0;
      let retryAfter: string | null = null;
      for (let i = 0; i < 21; i += 1) {
        const res = await fetch(`http://127.0.0.1:${port}/api/auth/refresh`, {
          method: 'POST',
          headers: { Origin: 'https://app.ruangkit.test' },
        });
        lastStatus = res.status;
        retryAfter = res.headers.get('retry-after');
      }
      expect(lastStatus).toBe(429);
      expect(retryAfter).toBe('60');
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      db.close();
    }
  });

  it('rejects scrypt overload with 503 auth-overloaded when concurrency + pending queue is full', async () => {
    const db = openSqliteDatabase(':memory:');
    const auth = new AuthUseCases(new SqliteUserRepository(db), new SqliteSessionRepository(db), await JwksService.create());
    const originalScrypt = crypto.scrypt;
    const pendingCallbacks: Array<() => void> = [];
    vi.spyOn(crypto, 'scrypt').mockImplementation(((_p: unknown, _s: unknown, _k: unknown, _o: unknown, cb: (err: Error | null, key: Buffer) => void) => {
      pendingCallbacks.push(() => cb(null, Buffer.alloc(64)));
    }) as unknown as typeof crypto.scrypt);

    try {
      // 2 active + 16 pending = 18 accepted into scrypt queue; 19th must reject immediately with 503
      const attempts = Array.from({ length: 19 }, (_, idx) =>
        auth.login({ email: `u${idx}@example.com`, password: 'password123' })
      );
      await new Promise((r) => setTimeout(r, 20));
      // Release all blocked scrypt calls so promises settle
      while (pendingCallbacks.length > 0) {
        pendingCallbacks.shift()!();
        await new Promise((r) => setTimeout(r, 5));
      }
      const results = await Promise.all(attempts);
      const overloaded = results.filter((r) => !r.ok && r.status === 503 && r.slug === 'auth-overloaded');
      expect(overloaded.length).toBeGreaterThanOrEqual(1);
    } finally {
      crypto.scrypt = originalScrypt;
      vi.restoreAllMocks();
      db.close();
    }
  });

  it('routes owner-known telemetry without scanning workspaceRepo.entries() and bounds per-owner queue', async () => {
    const entriesSpy = vi.fn(async () => []);
    const state = createInitialAppState({ name: 'Owner', email: 'owner@example.com' }, [], 'core-1');
    const workspaceRepo: IWorkspaceRepository = {
      get: vi.fn(async (uid: string) => (uid === 'usr-1' ? state : undefined)),
      set: vi.fn(async () => {}),
      entries: entriesSpy,
    };
    const coreRegistry = {
      getOwnerId: (coreId: string) => (coreId === 'core-1' ? 'usr-1' : undefined),
      listNodes: () => [],
      getClient: () => undefined,
      getDefaultCoreId: () => 'core-1',
    } as unknown as ICoreRegistry;

    const runtime = new WorkspaceRuntimeUseCases(workspaceRepo, {
      findByEmail: async () => undefined,
      findById: async () => ({ id: 'usr-1', name: 'Owner', email: 'owner@example.com', passwordHash: 'x', role: 'Administrator' }),
      hasAdministrator: async () => true,
      createAdministratorIfNone: async () => false,
      save: async () => {},
    }, coreRegistry);

    await runtime.handleIncomingMqttPacket('core-1', {
      coreId: 'core-1',
      topic: 'ruangkit/mcu-1/telemetry',
      payloadText: JSON.stringify({ temp: 25 }),
      receivedAtIso: new Date().toISOString(),
    });
    expect(entriesSpy).not.toHaveBeenCalled();

    let release!: () => void;
    const blocker = new Promise<void>((r) => { release = r; });
    const queued = Array.from({ length: 100 }, () => runtime.withUserMutation('usr-1', () => blocker));
    await expect(runtime.withUserMutation('usr-1', async () => 'overflow')).rejects.toMatchObject({ status: 429, slug: 'workspace-busy' });
    release();
    await Promise.all(queued);
    runtime.shutdownAutomationRuntime();
  });
});
