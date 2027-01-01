import type { Express } from 'express';
import { nowIso } from '@ruangkit/contracts';

export interface SystemRouteDeps {
  isShuttingDown?: () => boolean;
  isSigningReady?: () => boolean;
  checkDatabaseReady?: () => Promise<boolean>;
}

export function registerSystemRoutes(
  app: Express,
  openApiSpec: unknown,
  deps: SystemRouteDeps = {}
): void {
  app.get('/api/openapi.json', (_req, res) => {
    res.type('application/json').json(openApiSpec);
  });

  app.get('/api/health', (_req, res) => {
    res.json({
      status: 'ok',
      timestamp: nowIso(),
    });
  });

  app.get('/api/ready', async (_req, res) => {
    const shuttingDown = deps.isShuttingDown?.() ?? false;
    const signingReady = deps.isSigningReady?.() ?? true;
    let dbReady = true;
    if (!shuttingDown && deps.checkDatabaseReady) {
      dbReady = await Promise.race([
        deps.checkDatabaseReady().catch(() => false),
        new Promise<boolean>((resolve) => {
          const t = setTimeout(() => resolve(false), 2000);
          t.unref?.();
        }),
      ]);
    } else if (shuttingDown) {
      dbReady = false;
    }

    const ready = !shuttingDown && signingReady && dbReady;
    res.status(ready ? 200 : 503).json({
      status: ready ? 'ready' : 'not_ready',
      timestamp: nowIso(),
      checks: {
        database: dbReady ? 'ok' : 'unavailable',
        signing: signingReady ? 'ok' : 'unavailable',
        ...(shuttingDown ? { shuttingDown: true } : {}),
      },
    });
  });
}
