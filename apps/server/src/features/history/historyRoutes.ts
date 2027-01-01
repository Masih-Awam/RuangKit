import type { Express, Response } from 'express';
import { extractBearer, sendProblem, type TracedRequest } from '../../app/http.ts';
import type { IHistoryRepository } from '../../domain/ports.ts';
import type { TraceErrorLogger } from '../../infrastructure/TraceErrorLogger.ts';

export interface HistoryRouteDeps {
  authenticateBearer: (token: string | undefined) => Promise<{ id: string } | null | undefined> | { id: string } | null | undefined;
  historyRepo: IHistoryRepository;
  traceLogger: TraceErrorLogger;
}

export function registerHistoryRoutes(app: Express, deps: HistoryRouteDeps): void {
  app.get('/api/v1/history/activity', async (req: TracedRequest, res: Response) => {
    const user = await deps.authenticateBearer(extractBearer(req));
    if (!user) {
      sendProblem(req, res, 401, 'Unauthorized', 'Valid Bearer token required.', 'unauthorized');
      return;
    }
    const page = req.query.page ? Number(req.query.page) : 1;
    const pageSize = req.query.pageSize ? Number(req.query.pageSize) : 20;
    const result = await deps.historyRepo.queryActivity(user.id, {
      from: typeof req.query.from === 'string' ? req.query.from : undefined,
      to: typeof req.query.to === 'string' ? req.query.to : undefined,
      source: typeof req.query.source === 'string' ? req.query.source : undefined,
      search: typeof req.query.search === 'string' ? req.query.search : undefined,
      page: Number.isFinite(page) ? page : 1,
      pageSize: Number.isFinite(pageSize) ? pageSize : 20,
    });
    res.json(result);
  });

  app.get('/api/v1/history/energy', async (req: TracedRequest, res: Response) => {
    const user = await deps.authenticateBearer(extractBearer(req));
    if (!user) {
      sendProblem(req, res, 401, 'Unauthorized', 'Valid Bearer token required.', 'unauthorized');
      return;
    }
    const bucket = req.query.bucket === 'hour' ? 'hour' : 'day';
    const result = await deps.historyRepo.queryEnergy(user.id, {
      from: typeof req.query.from === 'string' ? req.query.from : undefined,
      to: typeof req.query.to === 'string' ? req.query.to : undefined,
      deviceId: typeof req.query.deviceId === 'string' ? req.query.deviceId : undefined,
      bucket,
    });
    res.json(result);
  });

  app.get('/api/v1/history/selection', async (req: TracedRequest, res: Response) => {
    const user = await deps.authenticateBearer(extractBearer(req));
    if (!user) {
      sendProblem(req, res, 401, 'Unauthorized', 'Valid Bearer token required.', 'unauthorized');
      return;
    }
    res.json({ sources: await deps.historyRepo.getDashboardHistorySources(user.id) });
  });

  app.put('/api/v1/history/selection', async (req: TracedRequest, res: Response) => {
    const user = await deps.authenticateBearer(extractBearer(req));
    if (!user) {
      sendProblem(req, res, 401, 'Unauthorized', 'Valid Bearer token required.', 'unauthorized');
      return;
    }
    const raw = (req.body as { sources?: unknown } | undefined)?.sources;
    if (!Array.isArray(raw)) {
      sendProblem(req, res, 422, 'Validation Error', 'sources array is required.', 'validation-error');
      return;
    }
    if (raw.length > 64) {
      sendProblem(req, res, 422, 'Validation Error', 'At most 64 dashboard history sources are allowed.', 'validation-error');
      return;
    }
    const valid: Array<{ targetType: 'device' | 'virtualPin'; targetId: string; property: string; endpoint?: string }> = [];
    for (const s of raw) {
      if (
        !s ||
        typeof s !== 'object' ||
        ((s as { targetType?: unknown }).targetType !== 'device' && (s as { targetType?: unknown }).targetType !== 'virtualPin') ||
        typeof (s as { targetId?: unknown }).targetId !== 'string' ||
        !(s as { targetId: string }).targetId.trim() ||
        typeof (s as { property?: unknown }).property !== 'string' ||
        !(s as { property: string }).property.trim()
      ) {
        sendProblem(req, res, 422, 'Validation Error', 'Invalid dashboard history source entry.', 'validation-error');
        return;
      }
      const entry = s as { targetType: 'device' | 'virtualPin'; targetId: string; property: string; endpoint?: unknown };
      valid.push({
        targetType: entry.targetType,
        targetId: entry.targetId.trim(),
        property: entry.property.trim(),
        ...(typeof entry.endpoint === 'string' && entry.endpoint.trim() ? { endpoint: entry.endpoint.trim() } : {}),
      });
    }
    await deps.historyRepo.setDashboardHistorySources(
      user.id,
      valid.map((entry) => ({
        sourceKey: `${entry.targetType}:::${entry.targetId}:${entry.property}:${entry.endpoint ?? ''}`,
        targetType: entry.targetType,
        coreId: '',
        adapterMode: '',
        targetId: entry.targetId,
        propertyKey: entry.property,
        endpoint: entry.endpoint ?? '',
        unit: '',
        kind: 'sensor' as const,
      }))
    );
    res.json({ sources: await deps.historyRepo.getDashboardHistorySources(user.id) });
  });
}
