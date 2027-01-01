import http from 'node:http';
import { describe, expect, it, vi } from 'vitest';
import { WebSocket } from 'ws';
import { WebSocketGateway } from '../../src/infrastructure/WebSocketGateway.ts';
import type { AuthUseCases } from '../../src/features/auth/AuthUseCases.ts';
import type { WorkspaceUseCases } from '../../src/features/workspace/WorkspaceUseCases.ts';
import { createInitialAppState } from '../../src/domain/workspaceFactory.ts';

describe('server/infrastructure/WebSocketGateway.security', () => {
  it('ignores stale heartbeat revalidation after client re-authenticates with a new generation', async () => {
    vi.useFakeTimers();
    try {
      let resolveOldAuth!: (val: unknown) => void;
      const auth = {
        authenticateBearer: vi.fn((token: string) => {
          if (token === 'old-tok') {
            return new Promise((r) => { resolveOldAuth = r; });
          }
          return Promise.resolve({ id: 'u1', name: 'U', email: 'u@e.com', role: 'Member' });
        }),
      } as unknown as AuthUseCases;

      const workspace = {
        attachRealtimeHub: vi.fn(),
        reconcilePendingTuyaCommands: vi.fn(async () => null),
        getOrCreateWorkspace: vi.fn(async () => createInitialAppState({ name: 'U', email: 'u@e.com' }, [], '')),
      } as unknown as WorkspaceUseCases;

      const gw = new WebSocketGateway(http.createServer(), auth, workspace);
      const internal = gw as unknown as {
        handleConnection: (ws: WebSocket, ip: string) => void;
        clients: Map<string, { id: string; socket: WebSocket; userId: string | null; role: string | null; token: string | null; authGeneration: number; lastValidatedAt: number; alive: boolean; closed: boolean }>;
      };

      const fakeWs = {
        readyState: WebSocket.OPEN,
        bufferedAmount: 0,
        ping: vi.fn(),
        send: vi.fn(),
        close: vi.fn(),
        terminate: vi.fn(),
        on: vi.fn(),
      } as unknown as WebSocket;

      internal.handleConnection(fakeWs, '127.0.0.1');
      const client = [...internal.clients.values()][0]!;
      client.userId = 'u1';
      client.role = 'Member';
      client.token = 'old-tok';
      client.authGeneration = 1;
      client.lastValidatedAt = Date.now() - 40_000;

      // Heartbeat fires and starts revalidating old-tok (generation 1)
      await vi.advanceTimersByTimeAsync(25_000);
      expect(auth.authenticateBearer).toHaveBeenCalledWith('old-tok');

      // Before old-tok revalidation settles, client re-authenticates with new-tok (generation 2)
      client.token = 'new-tok';
      client.authGeneration = 2;
      client.alive = true;

      // Stale old-tok revalidation resolves null -> must NOT close generation 2 session!
      resolveOldAuth(null);
      await Promise.resolve();
      await Promise.resolve();

      expect(fakeWs.close).not.toHaveBeenCalled();
      expect(client.closed).toBe(false);
      gw.close();
    } finally {
      vi.useRealTimers();
    }
  });
});
