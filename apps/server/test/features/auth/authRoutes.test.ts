import http from 'node:http';
import express, { type NextFunction, type Request, type Response } from 'express';
import { describe, expect, it, vi } from 'vitest';
import { registerAuthRoutes } from '../../../src/features/auth/authRoutes.ts';
import { AuthUseCases } from '../../../src/features/auth/AuthUseCases.ts';
import { openSqliteDatabase } from '../../../src/infrastructure/SqliteDatabase.ts';
import { SqliteSessionRepository, SqliteUserRepository } from '../../../src/infrastructure/repositories.ts';
import { JwksService } from '../../../src/infrastructure/JwksService.ts';
import { REFRESH_COOKIE, sendProblem, type TracedRequest } from '../../../src/app/http.ts';
import { createInitialAppState } from '../../../src/domain/workspaceFactory.ts';

async function startTestApp(publicBaseUrl = 'https://app.ruangkit.test') {
  const db = openSqliteDatabase(':memory:');
  const userRepo = new SqliteUserRepository(db);
  const sessionRepo = new SqliteSessionRepository(db);
  const auth = new AuthUseCases(userRepo, sessionRepo, await JwksService.create());
  const app = express();
  app.use(express.json());
  app.use((req: TracedRequest, _res, next) => {
    req.traceparent = '00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01';
    next();
  });
  const revokeToken = vi.fn();
  const revokeUser = vi.fn();
  registerAuthRoutes(app, {
    auth,
    workspace: {
      getOrCreateWorkspace: async () => createInitialAppState({ name: 'User', email: 'u@example.com' }, [], ''),
    },
    webSocketGateway: { revokeToken, revokeUser },
    publicBaseUrl,
  });
  app.use((err: unknown, req: TracedRequest, res: Response, _next: NextFunction) => {
    sendProblem(req, res, 500, 'Server Error', err instanceof Error ? err.message : 'err', 'internal-error');
  });

  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address() as { port: number };
  return {
    baseUrl: `http://127.0.0.1:${address.port}`,
    db,
    userRepo,
    auth,
    sessionRepo,
    revokeToken,
    revokeUser,
    close: async () => {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      db.close();
    },
  };
}

describe('server/features/auth/authRoutes', () => {
  it('rejects cross-origin auth requests and returns 410 for retired local login/register', async () => {
    const ctx = await startTestApp('https://app.ruangkit.test');
    try {
      for (const path of ['/api/auth/device/start', '/api/auth/device/status', '/api/auth/refresh', '/api/auth/logout']) {
        const res = await fetch(`${ctx.baseUrl}${path}`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Origin: 'https://evil.example',
          },
          body: JSON.stringify({ transactionId: 'tx-1' }),
        });
        expect(res.status).toBe(403);
      }

      for (const retiredPath of ['/api/auth/login', '/api/auth/register']) {
        const retiredRes = await fetch(`${ctx.baseUrl}${retiredPath}`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Origin: 'https://app.ruangkit.test',
          },
          body: JSON.stringify({ name: 'A', email: 'a@example.com', password: 'password123' }),
        });
        expect(retiredRes.status).toBe(410);
      }

      const secFetchRes = await fetch(`${ctx.baseUrl}/api/auth/device/start`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Sec-Fetch-Site': 'cross-site',
        },
        body: JSON.stringify({}),
      });
      expect(secFetchRes.status).toBe(403);
    } finally {
      await ctx.close();
    }
  });

  it('awaits durable logout revocation and returns 500 if revocation fails', async () => {
    const ctx = await startTestApp('https://app.ruangkit.test');
    try {
      const reg = await ctx.auth.register({ name: 'Alice', email: 'alice@example.com', password: 'password123' });
      expect(reg.ok).toBe(true);
      if (!reg.ok) throw new Error('expected registration');

      // Simulate DB outage during logout
      ctx.sessionRepo.revokeRefreshToken = async () => {
        throw new Error('DB unavailable');
      };
      const failedLogout = await fetch(`${ctx.baseUrl}/api/auth/logout`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${reg.token}`,
          Origin: 'https://app.ruangkit.test',
          Cookie: `${REFRESH_COOKIE}=${reg.refreshToken}`,
        },
      });
      expect(failedLogout.status).toBe(500);
      expect(ctx.revokeToken).not.toHaveBeenCalled();
    } finally {
      await ctx.close();
    }
  });
});
