import type { Express, Response } from 'express';
import { extractBearer, sendProblem, type TracedRequest } from '../../app/http.ts';
import type { SqliteHistoryRepository } from '../../infrastructure/SqliteHistoryRepository.ts';
import type { TraceErrorLogger } from '../../infrastructure/TraceErrorLogger.ts';

export interface HistoryRouteDeps {
  authenticateBearer: (token: string | undefined) => { id: string } | null | undefined;
  historyRepo: SqliteHistoryRepository;
  traceLogger: TraceErrorLogger;
}

export function registerHistoryRoutes(app: Express, deps: HistoryRouteDeps): void {
  app.get('/api/v1/history/activity', (req: TracedRequest, res: Response) => {
    const user = deps.authenticateBearer(extractBearer(req));
    if (!user) {
      sendProblem(req, res, 401, 'Unauthorized', 'Valid Bearer token required.', 'unauthorized');
      return;
    }
    const page = req.query.page ? Number(req.query.page) : 1;
    const pageSize = req.query.pageSize ? Number(req.query.pageSize) : 20;
    const result = deps.historyRepo.queryActivity(user.id, {
      from: typeof req.query.from === 'string' ? req.query.from : undefined,
      to: typeof req.query.to === 'string' ? req.query.to : undefined,
      source: typeof req.query.source === 'string' ? req.query.source : undefined,
      search: typeof req.query.search === 'string' ? req.query.search : undefined,
      page: Number.isFinite(page) ? page : 1,
      pageSize: Number.isFinite(pageSize) ? pageSize : 20,
    });
    res.json(result);
  });

  app.get('/api/v1/history/energy', (req: TracedRequest, res: Response) => {
    const user = deps.authenticateBearer(extractBearer(req));
    if (!user) {
      sendProblem(req, res, 401, 'Unauthorized', 'Valid Bearer token required.', 'unauthorized');
      return;
    }
    const bucket = req.query.bucket === 'hour' ? 'hour' : 'day';
    const result = deps.historyRepo.queryEnergy(user.id, {
      from: typeof req.query.from === 'string' ? req.query.from : undefined,
      to: typeof req.query.to === 'string' ? req.query.to : undefined,
      deviceId: typeof req.query.deviceId === 'string' ? req.query.deviceId : undefined,
      bucket,
    });
    res.json(result);
  });

  app.get('/api/v1/history/selection', (req: TracedRequest, res: Response) => {
    const user = deps.authenticateBearer(extractBearer(req));
    if (!user) {
      sendProblem(req, res, 401, 'Unauthorized', 'Valid Bearer token required.', 'unauthorized');
      return;
    }
    res.json({ sources: deps.historyRepo.getDashboardHistorySources(user.id) });
  });

  app.put('/api/v1/history/selection', (req: TracedRequest, res: Response) => {
    const user = deps.authenticateBearer(extractBearer(req));
    if (!user) {
      sendProblem(req, res, 401, 'Unauthorized', 'Valid Bearer token required.', 'unauthorized');
      return;
    }
    const raw = (req.body as { sources?: unknown } | undefined)?.sources;
    if (!Array.isArray(raw)) {
      sendProblem(req, res, 422, 'Validation Error', 'sources array is required.', 'validation-error');
      return;
    }
    const valid = raw.filter(
      (s): s is { targetType: 'device' | 'virtualPin'; targetId: string; property: string; endpoint?: string } =>
        Boolean(
          s &&
            typeof s === 'object' &&
            (s.targetType === 'device' || s.targetType === 'virtualPin') &&
            typeof s.targetId === 'string' &&
            typeof s.property === 'string'
        )
    );
    deps.historyRepo.setDashboardHistorySources(user.id, valid);
    res.json({ sources: deps.historyRepo.getDashboardHistorySources(user.id) });
  });
}
