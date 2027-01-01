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

  let dbCheckInFlight: Promise<boolean> | null = null;
  const runCoalescedDbCheck = (check: () => Promise<boolean>): Promise<boolean> => {
    if (!dbCheckInFlight) {
      dbCheckInFlight = check()
        .catch(() => false)
        .finally(() => {
          dbCheckInFlight = null;
        });
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    return Promise.race([
      dbCheckInFlight,
      new Promise<boolean>((resolve) => {
        timer = setTimeout(() => resolve(false), 2000);
        timer.unref?.();
      }),
    ]).finally(() => {
      if (timer) clearTimeout(timer);
    });
  };

  app.get('/api/ready', async (_req, res) => {
    const shuttingDownBefore = deps.isShuttingDown?.() ?? false;
    const signingReady = deps.isSigningReady?.() ?? true;
    const dbReady =
      !shuttingDownBefore && deps.checkDatabaseReady
        ? await runCoalescedDbCheck(deps.checkDatabaseReady)
        : !shuttingDownBefore;
    const shuttingDown = deps.isShuttingDown?.() ?? false;

    const ready = !shuttingDown && signingReady && dbReady;
    res.status(ready ? 200 : 503).json({
      status: ready ? 'ready' : 'not_ready',
      timestamp: nowIso(),
      checks: {
        database: shuttingDown ? 'unavailable' : dbReady ? 'ok' : 'unavailable',
        signing: signingReady ? 'ok' : 'unavailable',
        ...(shuttingDown ? { shuttingDown: true } : {}),
      },
    });
  });
}
