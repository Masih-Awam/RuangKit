import http from 'node:http';
import express from 'express';
import { describe, expect, it } from 'vitest';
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
});
