import http from 'node:http';
import express, { type NextFunction, type Request, type Response } from 'express';
import { describe, expect, it, vi } from 'vitest';
import { registerAuthRoutes } from '../../../src/features/auth/authRoutes.ts';
import { AuthUseCases } from '../../../src/features/auth/AuthUseCases.ts';
import { openSqliteDatabase } from '../../../src/infrastructure/SqliteDatabase.ts';
import { SqliteSessionRepository, SqliteUserRepository } from '../../../src/infrastructure/repositories.ts';
import { JwksService } from '../../../src/infrastructure/JwksService.ts';
import { sendProblem, type TracedRequest } from '../../../src/app/http.ts';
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
  it('rejects cross-origin login, register, refresh, and logout requests', async () => {
    const ctx = await startTestApp('https://app.ruangkit.test');
    try {
      for (const path of ['/api/auth/login', '/api/auth/register', '/api/auth/refresh', '/api/auth/logout']) {
        const res = await fetch(`${ctx.baseUrl}${path}`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Origin: 'https://evil.example',
          },
          body: JSON.stringify({ name: 'A', email: 'a@example.com', password: 'password123' }),
        });
        expect(res.status).toBe(403);
      }

      const secFetchRes = await fetch(`${ctx.baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Sec-Fetch-Site': 'cross-site',
        },
        body: JSON.stringify({ email: 'a@example.com', password: 'password123' }),
      });
      expect(secFetchRes.status).toBe(403);
    } finally {
      await ctx.close();
    }
  });

  it('awaits durable logout revocation and returns 500 if revocation fails', async () => {
    const ctx = await startTestApp('https://app.ruangkit.test');
    try {
      const regRes = await fetch(`${ctx.baseUrl}/api/auth/register`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: 'https://app.ruangkit.test',
        },
        body: JSON.stringify({ name: 'Alice', email: 'alice@example.com', password: 'password123' }),
      });
      expect(regRes.status).toBe(201);
      const body = (await regRes.json()) as { token: string };
      const setCookie = regRes.headers.get('set-cookie') || '';
      const cookiePair = setCookie.split(';')[0];

      // Simulate DB outage during logout
      ctx.sessionRepo.revokeRefreshToken = async () => {
        throw new Error('DB unavailable');
      };
      const failedLogout = await fetch(`${ctx.baseUrl}/api/auth/logout`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${body.token}`,
          Origin: 'https://app.ruangkit.test',
          Cookie: cookiePair,
        },
      });
      expect(failedLogout.status).toBe(500);
      expect(ctx.revokeToken).not.toHaveBeenCalled();
    } finally {
      await ctx.close();
    }
  });
});
