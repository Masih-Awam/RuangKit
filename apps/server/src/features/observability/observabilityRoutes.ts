import type { Express, NextFunction, Response } from 'express';
import {
  OBSERVABILITY_SEVERITIES,
  OBSERVABILITY_SOURCES,
  type AuthUser,
  type ClientErrorReportRequest,
  type ObservabilitySeverity,
  type ObservabilitySource,
} from '@ruangkit/contracts';
import { extractBearer, sendProblem, type TracedRequest } from '../../app/http.ts';
import { createSlidingWindowRateLimiter } from '../../app/rateLimit.ts';
import type { IWorkspaceRepository } from '../../domain/ports.ts';
import type { RuangKitCoreRegistry } from '../../infrastructure/RuangKitCoreRegistry.ts';
import type { ObservabilityRepository } from '../../infrastructure/observability/ObservabilityRepository.ts';
import type { ObservabilityService } from '../../infrastructure/observability/ObservabilityService.ts';
import { updateTraceContext } from '../../infrastructure/observability/ObservabilityContext.ts';
import { toRouteTemplate } from '../../infrastructure/observability/redaction.ts';

export interface ObservabilityRouteDeps {
  authenticateBearer: (token?: string) => Promise<AuthUser | null>;
  workspaceRepo: Pick<IWorkspaceRepository, 'getMemberRole'>;
  observabilityRepo: ObservabilityRepository;
  observabilityService: ObservabilityService;
  coreRegistry?: Pick<RuangKitCoreRegistry, 'getOwnerId' | 'getClient'>;
}

const VALID_SEVERITIES = new Set<string>(OBSERVABILITY_SEVERITIES);
const VALID_SOURCES = new Set<string>(OBSERVABILITY_SOURCES);

async function resolveVerifiedAccess(
  req: TracedRequest,
  res: Response,
  deps: ObservabilityRouteDeps
): Promise<{ userId: string; workspaceId: string; role: 'owner' | 'collaborator' } | null> {
  const user = await deps.authenticateBearer(extractBearer(req));
  if (!user) {
    sendProblem(req, res, 401, 'Unauthorized', 'Valid Bearer token required.', 'unauthorized');
    return null;
  }
  const requested = typeof req.headers['x-workspace-id'] === 'string' ? req.headers['x-workspace-id'].trim() : '';
  const workspaceId = requested || user.id;
  const role = deps.workspaceRepo.getMemberRole
    ? await deps.workspaceRepo.getMemberRole(workspaceId, user.id)
    : (workspaceId === user.id ? 'owner' : null);
  if (!role) {
    sendProblem(req, res, 403, 'Forbidden', 'Workspace membership required.', 'forbidden');
    return null;
  }
  updateTraceContext({ workspaceId, actorUserId: user.id, scope: 'workspace' });
  return { userId: user.id, workspaceId, role };
}

function parseCsvEnum<T extends string>(raw: unknown, allowed: Set<string>): T[] | undefined {
  if (typeof raw !== 'string' || !raw.trim()) return undefined;
  const items = raw
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter((s): s is T => allowed.has(s));
  return items.length > 0 ? items : undefined;
}

export function registerObservabilityRoutes(app: Express, deps: ObservabilityRouteDeps): void {
  const allowClientError = createSlidingWindowRateLimiter(60_000);
  const allowCorePull = createSlidingWindowRateLimiter(60_000);

  app.get('/api/observability/logs', async (req: TracedRequest, res: Response, next: NextFunction) => {
    try {
      const access = await resolveVerifiedAccess(req, res, deps);
      if (!access) return;

      const result = await deps.observabilityRepo.queryLogs(access, {
        from: typeof req.query.from === 'string' ? req.query.from : undefined,
        to: typeof req.query.to === 'string' ? req.query.to : undefined,
        severity: parseCsvEnum<ObservabilitySeverity>(req.query.severity, VALID_SEVERITIES),
        source: parseCsvEnum<ObservabilitySource>(req.query.source, VALID_SOURCES),
        search: typeof req.query.search === 'string' ? req.query.search : undefined,
        traceId: typeof req.query.traceId === 'string' ? req.query.traceId : undefined,
        cursor: typeof req.query.cursor === 'string' ? req.query.cursor : undefined,
        limit: req.query.limit ? Number(req.query.limit) : undefined,
      });
      res.json(result);
    } catch (err) {
      next(err);
    }
  });

  app.get('/api/observability/traces', async (req: TracedRequest, res: Response, next: NextFunction) => {
    try {
      const access = await resolveVerifiedAccess(req, res, deps);
      if (!access) return;

      const statusRaw = typeof req.query.status === 'string' ? req.query.status.trim() : '';
      const status = statusRaw === 'ok' || statusRaw === 'error' ? statusRaw : undefined;
      const result = await deps.observabilityRepo.queryTraces(access, {
        from: typeof req.query.from === 'string' ? req.query.from : undefined,
        to: typeof req.query.to === 'string' ? req.query.to : undefined,
        status,
        search: typeof req.query.search === 'string' ? req.query.search : undefined,
        cursor: typeof req.query.cursor === 'string' ? req.query.cursor : undefined,
        limit: req.query.limit ? Number(req.query.limit) : undefined,
      });
      res.json(result);
    } catch (err) {
      next(err);
    }
  });

  app.get('/api/observability/traces/:traceId', async (req: TracedRequest, res: Response, next: NextFunction) => {
    try {
      const access = await resolveVerifiedAccess(req, res, deps);
      if (!access) return;

      const traceId = String(req.params.traceId || '').trim();
      const detail = await deps.observabilityRepo.getTraceDetail(
        access,
        traceId,
        Boolean(deps.coreRegistry)
      );
      if (!detail) {
        sendProblem(req, res, 404, 'Not Found', 'Trace ID not found in active 7-day window.', 'trace-not-found');
        return;
      }
      res.json(detail);
    } catch (err) {
      next(err);
    }
  });

  app.get('/api/observability/summary', async (req: TracedRequest, res: Response, next: NextFunction) => {
    try {
      const access = await resolveVerifiedAccess(req, res, deps);
      if (!access) return;

      const windowHours = req.query.windowHours ? Number(req.query.windowHours) : 24;
      const stats = deps.observabilityService.getStats();
      const summary = await deps.observabilityRepo.getSummary(
        access,
        Number.isFinite(windowHours) ? windowHours : 24,
        { sampled: stats.sampled, sampleRate: stats.sampleRate }
      );
      res.json(summary);
    } catch (err) {
      next(err);
    }
  });

  app.get('/api/observability/export', async (req: TracedRequest, res: Response, next: NextFunction) => {
    try {
      const access = await resolveVerifiedAccess(req, res, deps);
      if (!access) return;

      const result = await deps.observabilityRepo.queryLogs(access, {
        from: typeof req.query.from === 'string' ? req.query.from : undefined,
        to: typeof req.query.to === 'string' ? req.query.to : undefined,
        severity: parseCsvEnum<ObservabilitySeverity>(req.query.severity, VALID_SEVERITIES),
        source: parseCsvEnum<ObservabilitySource>(req.query.source, VALID_SOURCES),
        search: typeof req.query.search === 'string' ? req.query.search : undefined,
        traceId: typeof req.query.traceId === 'string' ? req.query.traceId : undefined,
        limit: 200,
      });

      res.setHeader('Content-Disposition', 'attachment; filename="ruangkit-observability-logs.json"');
      res.json({
        exportedAt: new Date().toISOString(),
        retentionDays: result.retentionDays,
        retentionCutoffAt: result.retentionCutoffAt,
        count: result.items.length,
        truncated: result.nextCursor !== null,
        items: result.items,
      });
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/observability/client-errors', async (req: TracedRequest, res: Response, next: NextFunction) => {
    try {
      const access = await resolveVerifiedAccess(req, res, deps);
      if (!access) return;
      if (!allowClientError(`${access.userId}:${req.ip || 'unknown'}`, 20)) {
        sendProblem(req, res, 429, 'Too Many Requests', 'Client error rate limit exceeded.', 'rate-limit-exceeded');
        return;
      }

      const body = (req.body && typeof req.body === 'object' ? req.body : {}) as Partial<ClientErrorReportRequest>;
      const rawMessage = typeof body.message === 'string' ? body.message.trim() : '';
      if (!rawMessage) {
        sendProblem(req, res, 422, 'Unprocessable Content', 'Error message is required.', 'validation-error', {
          message: 'Error message is required.',
        });
        return;
      }

      const traceId =
        typeof body.traceId === 'string' && /^[0-9a-f]{8,32}$/i.test(body.traceId.trim())
          ? body.traceId.trim().toLowerCase()
          : undefined;

      // Default untrusted browser diagnostics to actor-private unless a server-verified
      // workspace operation already established trace scope in this workspace.
      let verifiedWorkspaceTrace = false;
      if (traceId && typeof deps.observabilityRepo.getTraceDetail === 'function') {
        try {
          const detail = await deps.observabilityRepo.getTraceDetail(access, traceId);
          verifiedWorkspaceTrace = Boolean(
            detail &&
              (detail.spans.some((s) => s.scope === 'workspace' && s.workspaceId === access.workspaceId) ||
                detail.logs.some(
                  (l) => l.scope === 'workspace' && l.workspaceId === access.workspaceId && l.originLabel !== 'browser_untrusted'
                ))
          );
        } catch {
          verifiedWorkspaceTrace = false;
        }
      }
      if (!verifiedWorkspaceTrace) {
        updateTraceContext({ scope: 'actor', workspaceId: undefined, actorUserId: access.userId });
      }

      const err = new Error(rawMessage.slice(0, 500));
      err.name = typeof body.name === 'string' && body.name.trim() ? body.name.trim().slice(0, 80) : 'ClientError';
      if (typeof body.stack === 'string' && body.stack.trim()) {
        err.stack = body.stack.slice(0, 2000);
      }

      const event = deps.observabilityService.logEvent({
        severity: 'error',
        source: 'browser',
        eventName: 'browser.error',
        message: rawMessage.slice(0, 500),
        error: err,
        traceId,
        workspaceId: verifiedWorkspaceTrace ? access.workspaceId : undefined,
        actorUserId: access.userId,
        scope: verifiedWorkspaceTrace ? 'workspace' : 'actor',
        originLabel: 'browser_untrusted',
        routeTemplate: typeof body.route === 'string' ? toRouteTemplate(body.route, 120) : undefined,
        metadata: {
          untrustedClientReport: true,
          ...(typeof body.component === 'string' && body.component.trim()
            ? { component: body.component.trim().slice(0, 80) }
            : {}),
        },
        emitStdout: false,
      });

      res.status(202).json({ accepted: true, eventId: event.eventId });
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/observability/core-logs', async (req: TracedRequest, res: Response, next: NextFunction) => {
    try {
      const access = await resolveVerifiedAccess(req, res, deps);
      if (!access) return;

      const body = (req.body && typeof req.body === 'object' ? req.body : {}) as {
        coreId?: unknown;
        module?: unknown;
        level?: unknown;
        limit?: unknown;
      };
      const coreId = typeof body.coreId === 'string' ? body.coreId.trim() : '';
      if (!coreId || !deps.coreRegistry) {
        sendProblem(req, res, 404, 'Core Not Found', 'Core node not found.', 'core-not-found');
        return;
      }
      if ((await deps.coreRegistry.getOwnerId(coreId)) !== access.workspaceId) {
        sendProblem(req, res, 404, 'Core Not Found', 'Core node not found.', 'core-not-found');
        return;
      }
      const client = deps.coreRegistry.getClient(coreId);
      if (!client) {
        res.json({ available: false, reason: 'Core client is not connected.', fetched: 0, queued: 0, excluded: 0 });
        return;
      }

      if (!allowCorePull(`${access.workspaceId}:${coreId}`, 10)) {
        sendProblem(req, res, 429, 'Too Many Requests', 'Core log pull rate limit exceeded.', 'rate-limit-exceeded');
        return;
      }
      const limit = Math.min(100, Math.max(1, Number(body.limit) || 50));
      try {
        const logs = await client.fetchLogs(
          {
            module: typeof body.module === 'string' ? body.module.trim() || undefined : undefined,
            level: typeof body.level === 'string' ? body.level.trim() || undefined : undefined,
            limit,
          },
          req.traceparent!
        );

        // Re-verify ownership and membership after upstream await before ingesting
        const stillOwner = (await deps.coreRegistry.getOwnerId(coreId)) === access.workspaceId;
        const stillMember = deps.workspaceRepo.getMemberRole
          ? Boolean(await deps.workspaceRepo.getMemberRole(access.workspaceId, access.userId))
          : access.workspaceId === access.userId;
        if (!stillOwner || !stillMember) {
          sendProblem(req, res, 403, 'Forbidden', 'Workspace membership or Core ownership changed.', 'forbidden');
          return;
        }

        let queued = 0;
        let excluded = 0;
        for (const entry of logs) {
          const outcome = deps.observabilityService.ingestCoreLogDetailed(access.workspaceId, coreId, entry);
          if (outcome.status === 'queued') {
            queued += 1;
          } else {
            excluded += 1;
          }
        }
        await deps.observabilityService.flush();
        res.json({
          available: true,
          coreId,
          fetched: logs.length,
          queued,
          excluded,
        });
      } catch (coreErr) {
        deps.observabilityService.logEvent({
          severity: 'warn',
          source: 'core',
          eventName: 'core.logs.pull_failed',
          message: 'On-demand Core log pull failed.',
          error: coreErr,
          workspaceId: access.workspaceId,
          actorUserId: access.userId,
          scope: 'workspace',
          coreId,
          emitStdout: false,
        });
        res.json({
          available: false,
          coreId,
          fetched: 0,
          queued: 0,
          excluded: 0,
          reason: 'Core logs unavailable. Check trace details for sanitized diagnostics.',
        });
      }
    } catch (err) {
      next(err);
    }
  });
}
