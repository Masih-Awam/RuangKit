import type { Express, NextFunction, Response } from 'express';
import { extractBearer, sendProblem, type TracedRequest } from '../../app/http.ts';
import type { AuthUseCases } from '../auth/AuthUseCases.ts';
import type { RuangKitCoreRegistry } from '../../infrastructure/RuangKitCoreRegistry.ts';
import type { TraceErrorLogger } from '../../infrastructure/TraceErrorLogger.ts';

export interface CoreRouteDeps {
  auth: Pick<AuthUseCases, 'authenticateBearer'>;
  coreRegistry: Pick<RuangKitCoreRegistry, 'getOwnerId' | 'getClient'>;
  traceLogger: Pick<TraceErrorLogger, 'getByTraceId'>;
}

export function registerCoreRoutes(app: Express, deps: CoreRouteDeps): void {
  const { auth: authUseCases, coreRegistry, traceLogger } = deps;

  // W3C Trace lookup endpoint (Administrator-only, maps masked 5xx traceId -> original server log)
  app.get('/api/admin/traces/:traceId', (req: TracedRequest, res: Response) => {
    const user = authUseCases.authenticateBearer(extractBearer(req));
    if (!user) {
      sendProblem(req, res, 401, 'Unauthorized', 'Valid Bearer token required.', 'unauthorized');
      return;
    }
    if (user.role !== 'Administrator') {
      sendProblem(req, res, 403, 'Forbidden', 'Administrator role required.', 'forbidden');
      return;
    }
    const trace = traceLogger.getByTraceId(String(req.params.traceId));
    if (!trace) {
      sendProblem(req, res, 404, 'Not Found', 'Trace ID not found.', 'trace-not-found');
      return;
    }
    res.json({ trace });
  });

  // Core Remote Console & SQLite DB Inspector (FE -> Cloud -> Core Port X)
  app.get('/api/cores/:coreId/db', async (req: TracedRequest, res: Response, next: NextFunction) => {
    try {
      const user = authUseCases.authenticateBearer(extractBearer(req));
      if (!user) {
        sendProblem(req, res, 401, 'Unauthorized', 'Valid Bearer token required.', 'unauthorized');
        return;
      }
      if (user.role !== 'Administrator') {
        sendProblem(req, res, 403, 'Forbidden', 'Administrator role required.', 'forbidden');
        return;
      }
      const coreId = String(req.params.coreId).trim();
      if (coreRegistry.getOwnerId(coreId) !== user.id) {
        sendProblem(req, res, 404, 'Core Not Found', 'Core node not found.', 'core-not-found');
        return;
      }
      const client = coreRegistry.getClient(coreId);
      if (!client) {
        sendProblem(req, res, 404, 'Core Not Found', 'Core node not found.', 'core-not-found');
        return;
      }
      const table = typeof req.query.table === 'string' ? req.query.table : 'core_logs';
      const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 25));
      const data = await client.inspectDatabase(table, limit, req.traceparent!);
      res.json(data);
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/cores/:coreId/console', async (req: TracedRequest, res: Response, next: NextFunction) => {
    try {
      const user = authUseCases.authenticateBearer(extractBearer(req));
      if (!user) {
        sendProblem(req, res, 401, 'Unauthorized', 'Valid Bearer token required.', 'unauthorized');
        return;
      }
      if (user.role !== 'Administrator') {
        sendProblem(req, res, 403, 'Forbidden', 'Administrator role required.', 'forbidden');
        return;
      }
      const coreId = String(req.params.coreId).trim();
      if (coreRegistry.getOwnerId(coreId) !== user.id) {
        sendProblem(req, res, 404, 'Core Not Found', 'Core node not found.', 'core-not-found');
        return;
      }
      const client = coreRegistry.getClient(coreId);
      if (!client) {
        sendProblem(req, res, 404, 'Core Not Found', 'Core node not found.', 'core-not-found');
        return;
      }
      const body = req.body;
      const command = body && typeof body === 'object' && typeof body.command === 'string' ? body.command : '';
      if (!command.trim()) {
        sendProblem(req, res, 422, 'Unprocessable Content', 'Console command required.', 'validation-error', {
          command: 'Command required.',
        });
        return;
      }
      const result = await client.runConsoleCommand(command, req.traceparent!);
      res.json(result);
    } catch (err) {
      next(err);
    }
  });
}
