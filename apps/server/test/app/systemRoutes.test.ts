import http from 'node:http';
import express from 'express';
import { describe, expect, it, vi } from 'vitest';
import { registerSystemRoutes } from '../../src/app/systemRoutes.ts';

describe('server/app/systemRoutes', () => {
  it('separates /api/health liveness from /api/ready DB/signing/shutdown readiness', async () => {
    let dbHealthy = true;
    let signingReady = true;
    let shuttingDown = false;

    const app = express();
    registerSystemRoutes(app, { openapi: '3.1.0' }, {
      checkDatabaseReady: async () => dbHealthy,
      isSigningReady: () => signingReady,
      isShuttingDown: () => shuttingDown,
    });

    const server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as { port: number };
    const base = `http://127.0.0.1:${port}`;
    try {
      const health = await fetch(`${base}/api/health`);
      expect(health.status).toBe(200);

      const readyOk = await fetch(`${base}/api/ready`);
      expect(readyOk.status).toBe(200);
      expect(await readyOk.json()).toMatchObject({
        status: 'ready',
        checks: { database: 'ok', signing: 'ok' },
      });

      // DB outage -> 503 not_ready, then recovers -> 200 ready
      dbHealthy = false;
      const readyDbDown = await fetch(`${base}/api/ready`);
      expect(readyDbDown.status).toBe(503);
      expect(await readyDbDown.json()).toMatchObject({
        status: 'not_ready',
        checks: { database: 'unavailable', signing: 'ok' },
      });

      dbHealthy = true;
      const readyRecovered = await fetch(`${base}/api/ready`);
      expect(readyRecovered.status).toBe(200);

      // Signing not ready -> 503
      signingReady = false;
      expect((await fetch(`${base}/api/ready`)).status).toBe(503);
      signingReady = true;

      // Shutting down -> 503 even though /api/health is 200
      shuttingDown = true;
      expect((await fetch(`${base}/api/ready`)).status).toBe(503);
      expect((await fetch(`${base}/api/health`)).status).toBe(200);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it('coalesces concurrent /api/ready DB probes and rechecks shuttingDown after await', async () => {
    let calls = 0;
    let shuttingDown = false;
    let resolveProbe!: (ok: boolean) => void;
    let markStarted!: () => void;
    const probeStarted = new Promise<void>((r) => { markStarted = r; });
    const app = express();
    registerSystemRoutes(app, {}, {
      checkDatabaseReady: () => {
        calls += 1;
        markStarted();
        return new Promise<boolean>((r) => { resolveProbe = r; });
      },
      isShuttingDown: () => shuttingDown,
    });
    const server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as { port: number };
    const base = `http://127.0.0.1:${port}`;
    try {
      const p1 = fetch(`${base}/api/ready`);
      const p2 = fetch(`${base}/api/ready`);
      const p3 = fetch(`${base}/api/ready`);
      await probeStarted;
      await new Promise((r) => setTimeout(r, 20));
      expect(calls).toBe(1);

      // Shutdown begins mid-probe -> all coalesced probes must return 503
      shuttingDown = true;
      resolveProbe(true);
      const responses = await Promise.all([p1, p2, p3]);
      expect(responses.every((r) => r.status === 503)).toBe(true);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it('keeps single-flight DB probe across >2000ms timeout windows without starting overlapping queries', async () => {
    vi.useFakeTimers();
    let calls = 0;
    let resolveSlow!: (ok: boolean) => void;
    const app = express();
    registerSystemRoutes(app, {}, {
      checkDatabaseReady: () => {
        calls += 1;
        if (calls === 1) return new Promise<boolean>((r) => { resolveSlow = r; });
        return Promise.resolve(true);
      },
    });
    const handler = (app as unknown as { router: { stack: Array<{ route?: { path?: string; stack: Array<{ handle: (req: unknown, res: unknown) => Promise<void> }> } }> } }).router.stack
      .find((layer) => layer.route?.path === '/api/ready')!.route!.stack[0]!.handle;

    const invokeReady = async () => {
      let statusCode = 200;
      let payload: unknown;
      const res = {
        status(code: number) { statusCode = code; return this; },
        json(body: unknown) { payload = body; return this; },
      };
      await handler({}, res);
      return { statusCode, payload };
    };

    try {
      const p1 = invokeReady();
      await vi.advanceTimersByTimeAsync(2000);
      expect((await p1).statusCode).toBe(503);
      expect(calls).toBe(1);

      // Second request while slow query 1 is still pending must NOT start a second DB query
      const p2 = invokeReady();
      await vi.advanceTimersByTimeAsync(2000);
      expect((await p2).statusCode).toBe(503);
      expect(calls).toBe(1);

      // Once slow query 1 settles, next probe starts fresh query 2 and recovers to 200
      resolveSlow(false);
      await Promise.resolve();
      await Promise.resolve();
      const p3 = await invokeReady();
      expect(calls).toBe(2);
      expect(p3.statusCode).toBe(200);
    } finally {
      vi.useRealTimers();
    }
  });
});
