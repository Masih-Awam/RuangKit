import type { Express, NextFunction, Response } from 'express';
import { extractBearer, sendProblem, type TracedRequest } from '../../app/http.ts';
import type { IWorkspaceRepository } from '../../domain/ports.ts';
import type { AuthUseCases } from '../auth/AuthUseCases.ts';
import type { RuangKitCoreRegistry } from '../../infrastructure/RuangKitCoreRegistry.ts';
import type { TraceErrorLogger } from '../../infrastructure/TraceErrorLogger.ts';
import { updateTraceContext } from '../../infrastructure/observability/ObservabilityContext.ts';

export interface CoreRouteDeps {
  auth: Pick<AuthUseCases, 'authenticateBearer'>;
  coreRegistry: Pick<RuangKitCoreRegistry, 'getOwnerId' | 'getClient'>;
  traceLogger: Pick<TraceErrorLogger, 'getByTraceId'>;
  workspaceRepo?: Pick<IWorkspaceRepository, 'getMemberRole'>;
}

async function resolveWorkspaceAccess(
  req: TracedRequest,
  res: Response,
  deps: CoreRouteDeps
): Promise<{ userId: string; workspaceId: string; role: 'owner' | 'collaborator' } | null> {
  const user = await deps.auth.authenticateBearer(extractBearer(req));
  if (!user) {
    sendProblem(req, res, 401, 'Unauthorized', 'Valid Bearer token required.', 'unauthorized');
    return null;
  }
  const requested = typeof req.headers['x-workspace-id'] === 'string' ? req.headers['x-workspace-id'].trim() : '';
  const workspaceId = requested || user.id;
  const role = deps.workspaceRepo?.getMemberRole
    ? await deps.workspaceRepo.getMemberRole(workspaceId, user.id)
    : (workspaceId === user.id ? 'owner' : null);
  if (!role) {
    sendProblem(req, res, 403, 'Forbidden', 'Workspace membership required.', 'forbidden');
    return null;
  }
  updateTraceContext({ workspaceId, actorUserId: user.id, scope: 'workspace' });
  return { userId: user.id, workspaceId, role };
}

export function registerCoreRoutes(app: Express, deps: CoreRouteDeps): void {
  const { coreRegistry, traceLogger } = deps;

  // W3C Trace lookup endpoint (strictly workspace-scoped; never returns ownerless/cross-tenant traces)
  app.get('/api/admin/traces/:traceId', async (req: TracedRequest, res: Response) => {
    const access = await resolveWorkspaceAccess(req, res, deps);
    if (!access) return;
    const trace = await traceLogger.getByTraceId(String(req.params.traceId));
    if (!trace || !trace.workspaceId || trace.workspaceId !== access.workspaceId) {
      sendProblem(req, res, 404, 'Not Found', 'Trace ID not found.', 'trace-not-found');
      return;
    }
    res.json({ trace });
  });

  // Core Remote Console & SQLite DB Inspector (Workspace members)
  app.get('/api/cores/:coreId/db', async (req: TracedRequest, res: Response, next: NextFunction) => {
    try {
      const access = await resolveWorkspaceAccess(req, res, deps);
      if (!access) return;
      const coreId = String(req.params.coreId).trim();
      if ((await coreRegistry.getOwnerId(coreId)) !== access.workspaceId) {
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
      const access = await resolveWorkspaceAccess(req, res, deps);
      if (!access) return;
      const coreId = String(req.params.coreId).trim();
      if ((await coreRegistry.getOwnerId(coreId)) !== access.workspaceId) {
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

type IrProxyMethod = 'GET' | 'POST' | 'PATCH' | 'DELETE';

function coreIrPath(raw: string): string {
  // Only fixed IR route suffixes built by this router are forwarded.
  if (
    !(raw.startsWith('/api/v1/tuya/local/ir/') || raw.startsWith('/api/v1/commands/')) ||
    raw.includes('..')
  ) {
    throw new Error('Invalid Core IR proxy path');
  }
  return raw;
}

async function requireOwnedCore(
  req: TracedRequest,
  res: Response,
  deps: CoreRouteDeps,
  coreIdOverride?: string
): Promise<{ coreId: string; client: NonNullable<ReturnType<CoreRouteDeps['coreRegistry']['getClient']>> } | null> {
  const access = await resolveWorkspaceAccess(req, res, deps);
  if (!access) return null;
  const coreId = String(coreIdOverride ?? req.params.coreId ?? '').trim();
  if (!coreId || (await deps.coreRegistry.getOwnerId(coreId)) !== access.workspaceId) {
    sendProblem(req, res, 404, 'Core Not Found', 'Core node not found.', 'core-not-found');
    return null;
  }
  const client = deps.coreRegistry.getClient(coreId);
  if (!client) {
    sendProblem(req, res, 404, 'Core Not Found', 'Core node not found.', 'core-not-found');
    return null;
  }
  return { coreId, client };
}

function registerIrProxy(
  app: Express,
  deps: CoreRouteDeps,
  method: IrProxyMethod,
  route: string,
  corePath: (req: TracedRequest) => string,
  bodyOf: (req: TracedRequest) => unknown
): void {
  app[method.toLowerCase() as 'get' | 'post' | 'patch' | 'delete'](route, async (req, res, next) => {
    try {
      const owned = await requireOwnedCore(req, res, deps);
      if (!owned) return;
      const traced = req as TracedRequest;
      const path = coreIrPath(corePath(traced));
      const result = await owned.client.tuyaIrRequest(
        method,
        path,
        method === 'GET' || method === 'DELETE' ? undefined : bodyOf(traced),
        traced.traceparent!
      );
      res.status(result.status).json(result.data);
    } catch (err) {
      next(err);
    }
  });
}

type CloudProxyMethod = 'GET' | 'POST' | 'PUT' | 'DELETE';

function coreCloudPath(raw: string): string {
  if (!raw.startsWith('/api/v1/tuya/cloud/') || raw.includes('..')) {
    throw new Error('Invalid Core Cloud proxy path');
  }
  return raw;
}

async function requireOwnedCoreAdmin(
  req: TracedRequest,
  res: Response,
  deps: CoreRouteDeps,
  coreIdOverride?: string
): Promise<{ coreId: string; client: NonNullable<ReturnType<CoreRouteDeps['coreRegistry']['getClient']>> } | null> {
  return requireOwnedCore(req, res, deps, coreIdOverride);
}

function registerCloudProxy(
  app: Express,
  deps: CoreRouteDeps,
  method: CloudProxyMethod,
  route: string,
  corePath: (req: TracedRequest) => string,
  bodyOf: (req: TracedRequest) => unknown
): void {
  app[method.toLowerCase() as 'get' | 'post' | 'put' | 'delete'](route, async (req, res, next) => {
    try {
      const owned = await requireOwnedCoreAdmin(req, res, deps);
      if (!owned) return;
      const traced = req as TracedRequest;
      const path = coreCloudPath(corePath(traced));
      const result = await owned.client.tuyaCloudRequest(
        method,
        path,
        method === 'GET' || method === 'DELETE' ? undefined : bodyOf(traced),
        traced.traceparent!
      );
      res.status(result.status).json(result.data);
    } catch (err) {
      next(err);
    }
  });
}

export function registerTuyaIrRoutes(app: Express, deps: CoreRouteDeps): void {
  const req = (r: TracedRequest, name: string) => encodeURIComponent(String(r.params[name] || ''));
  registerIrProxy(
    app,
    deps,
    'GET',
    '/api/cores/:coreId/tuya/ir/remotes',
    (r) => `/api/v1/tuya/local/ir/remotes?deviceId=${encodeURIComponent(String(r.query.deviceId || ''))}`,
    () => undefined
  );
  registerIrProxy(
    app,
    deps,
    'POST',
    '/api/cores/:coreId/tuya/ir/remotes',
    () => '/api/v1/tuya/local/ir/remotes',
    (r) => r.body
  );
  registerIrProxy(
    app,
    deps,
    'PATCH',
    '/api/cores/:coreId/tuya/ir/remotes/:remoteId',
    (r) => `/api/v1/tuya/local/ir/remotes/${req(r, 'remoteId')}`,
    (r) => r.body
  );
  registerIrProxy(
    app,
    deps,
    'DELETE',
    '/api/cores/:coreId/tuya/ir/remotes/:remoteId',
    (r) => `/api/v1/tuya/local/ir/remotes/${req(r, 'remoteId')}`,
    () => undefined
  );
  registerIrProxy(
    app,
    deps,
    'GET',
    '/api/cores/:coreId/tuya/ir/remotes/:remoteId/codes',
    (r) => `/api/v1/tuya/local/ir/remotes/${req(r, 'remoteId')}/codes`,
    () => undefined
  );
  registerIrProxy(
    app,
    deps,
    'POST',
    '/api/cores/:coreId/tuya/ir/remotes/:remoteId/codes',
    (r) => `/api/v1/tuya/local/ir/remotes/${req(r, 'remoteId')}/codes`,
    (r) => r.body
  );
  registerIrProxy(
    app,
    deps,
    'PATCH',
    '/api/cores/:coreId/tuya/ir/codes/:codeId',
    (r) => `/api/v1/tuya/local/ir/codes/${req(r, 'codeId')}`,
    (r) => r.body
  );
  registerIrProxy(
    app,
    deps,
    'DELETE',
    '/api/cores/:coreId/tuya/ir/codes/:codeId',
    (r) => `/api/v1/tuya/local/ir/codes/${req(r, 'codeId')}`,
    () => undefined
  );
  registerIrProxy(
    app,
    deps,
    'POST',
    '/api/cores/:coreId/tuya/ir/codes/:codeId/send',
    (r) => `/api/v1/tuya/local/ir/codes/${req(r, 'codeId')}/send`,
    (r) => r.body
  );
  registerIrProxy(
    app,
    deps,
    'POST',
    '/api/cores/:coreId/tuya/ir/learn',
    () => '/api/v1/tuya/local/ir/learn',
    (r) => r.body
  );
  registerIrProxy(
    app,
    deps,
    'GET',
    '/api/cores/:coreId/tuya/ir/operations',
    (r) => {
      const q = new URLSearchParams();
      if (typeof r.query.deviceId === 'string' && r.query.deviceId) q.set('deviceId', r.query.deviceId);
      if (typeof r.query.limit === 'string' && r.query.limit) q.set('limit', r.query.limit);
      const suffix = q.toString();
      return `/api/v1/tuya/local/ir/operations${suffix ? `?${suffix}` : ''}`;
    },
    () => undefined
  );
  registerIrProxy(
    app,
    deps,
    'GET',
    '/api/cores/:coreId/tuya/ir/operations/:operationId',
    (r) => `/api/v1/tuya/local/ir/operations/${req(r, 'operationId')}`,
    () => undefined
  );
  registerIrProxy(
    app,
    deps,
    'DELETE',
    '/api/cores/:coreId/tuya/ir/operations/:operationId',
    (r) => `/api/v1/tuya/local/ir/operations/${req(r, 'operationId')}`,
    () => undefined
  );
  registerIrProxy(
    app,
    deps,
    'POST',
    '/api/cores/:coreId/tuya/ir/operations/:operationId/remediate',
    (r) => `/api/v1/tuya/local/ir/operations/${req(r, 'operationId')}/remediate`,
    (r) => r.body ?? {}
  );
  registerIrProxy(
    app,
    deps,
    'GET',
    '/api/cores/:coreId/tuya/ir/commands/:commandId',
    (r) => `/api/v1/commands/${req(r, 'commandId')}`,
    () => undefined
  );
  app.post('/api/cores/:coreId/tuya/ir/export', async (req, res, next) => {
    try {
      const owned = await requireOwnedCoreAdmin(req as TracedRequest, res, deps);
      if (!owned) return;
      const traced = req as TracedRequest;
      const result = await owned.client.tuyaIrRequest(
        'POST',
        coreIrPath('/api/v1/tuya/local/ir/export'),
        traced.body,
        traced.traceparent!
      );
      res
        .status(result.status)
        .set('Content-Type', 'application/json; charset=utf-8')
        .set('Content-Disposition', 'attachment; filename="ruangkit-ir-library.ruangkit-ir.json"')
        .set('Cache-Control', 'no-store')
        .set('Pragma', 'no-cache')
        .set('X-Content-Type-Options', 'nosniff')
        .send(JSON.stringify(result.data));
    } catch (err) {
      next(err);
    }
  });
  app.post('/api/cores/:coreId/tuya/ir/import', async (req, res, next) => {
    try {
      const owned = await requireOwnedCoreAdmin(req as TracedRequest, res, deps);
      if (!owned) return;
      const traced = req as TracedRequest;
      const result = await owned.client.tuyaIrRequest(
        'POST',
        coreIrPath('/api/v1/tuya/local/ir/import'),
        traced.body,
        traced.traceparent!
      );
      res.status(result.status).json(result.data);
    } catch (err) {
      next(err);
    }
  });
  app.post('/api/cores/:coreId/tuya/ir/import/preview', async (req, res, next) => {
    try {
      const owned = await requireOwnedCoreAdmin(req as TracedRequest, res, deps);
      if (!owned) return;
      const traced = req as TracedRequest;
      const result = await owned.client.tuyaIrRequest(
        'POST',
        coreIrPath('/api/v1/tuya/local/ir/import/preview'),
        traced.body,
        traced.traceparent!
      );
      res.status(result.status).json(result.data);
    } catch (err) {
      next(err);
    }
  });
  registerIrProxy(
    app,
    deps,
    'POST',
    '/api/cores/:coreId/tuya/ir/copy',
    () => '/api/v1/tuya/local/ir/copy',
    (r) => r.body
  );
  registerIrProxy(
    app,
    deps,
    'POST',
    '/api/cores/:coreId/tuya/ir/copy/preview',
    () => '/api/v1/tuya/local/ir/copy/preview',
    (r) => r.body
  );
  for (const preview of [false, true]) {
    app.post(preview ? '/api/tuya/ir/copy/preview' : '/api/tuya/ir/copy', async (req, res, next) => {
      try {
        const traced = req as TracedRequest;
        const body = traced.body && typeof traced.body === 'object' ? traced.body as Record<string, unknown> : {};
        const sourceCoreId = typeof body.sourceCoreId === 'string' ? body.sourceCoreId : '';
        const targetCoreId = typeof body.targetCoreId === 'string' ? body.targetCoreId : '';
        const sourceDeviceId = typeof body.sourceDeviceId === 'string' ? body.sourceDeviceId : '';
        const targetDeviceId = typeof body.targetDeviceId === 'string' ? body.targetDeviceId : '';
        const mode = typeof body.mode === 'string' ? body.mode : 'reject';
        const remotes = Array.isArray(body.remotes) ? body.remotes : undefined;
        if (!sourceCoreId || !targetCoreId || !sourceDeviceId || !targetDeviceId) {
          res.status(400).json({ error: 'sourceCoreId, targetCoreId, sourceDeviceId, and targetDeviceId are required' });
          return;
        }
        const sourceOwned = await requireOwnedCoreAdmin(traced, res, deps, sourceCoreId);
        if (!sourceOwned) return;
        if (sourceCoreId === targetCoreId) {
          const sameResult = await sourceOwned.client.tuyaIrRequest(
            'POST',
            coreIrPath(preview ? '/api/v1/tuya/local/ir/copy/preview' : '/api/v1/tuya/local/ir/copy'),
            { sourceDeviceId, targetDeviceId, mode, ...(remotes ? { remotes } : {}) },
            traced.traceparent!
          );
          res.status(sameResult.status).json(sameResult.data);
          return;
        }
        const targetOwned = await requireOwnedCoreAdmin(traced, res, deps, targetCoreId);
        if (!targetOwned) return;
        const exported = await sourceOwned.client.tuyaIrRequest(
          'POST',
          coreIrPath('/api/v1/tuya/local/ir/export'),
          { deviceId: sourceDeviceId, ...(remotes ? { remotes } : {}) },
          traced.traceparent!
        );
        if (exported.status < 200 || exported.status >= 300) {
          res.status(exported.status).json(exported.data);
          return;
        }
        const imported = await targetOwned.client.tuyaIrRequest(
          'POST',
          coreIrPath(preview ? '/api/v1/tuya/local/ir/import/preview' : '/api/v1/tuya/local/ir/import'),
          { deviceId: targetDeviceId, mode, dryRun: preview, document: exported.data },
          traced.traceparent!
        );
        const summary = imported.data && typeof imported.data === 'object' ? imported.data as Record<string, unknown> : {};
        res.status(imported.status).json({
          ...summary,
          preview,
          sourceDeviceId,
          targetDeviceId,
        });
      } catch (err) {
        next(err);
      }
    });
  }
}

export function registerTuyaCloudRoutes(app: Express, deps: CoreRouteDeps): void {
  registerCloudProxy(
    app,
    deps,
    'POST',
    '/api/cores/:coreId/tuya/cloud/sync',
    () => '/api/v1/tuya/cloud/sync',
    (r) => r.body ?? {}
  );
  registerCloudProxy(
    app,
    deps,
    'POST',
    '/api/cores/:coreId/tuya/cloud/refresh',
    (r) => {
      const body = r.body && typeof r.body === 'object' ? r.body as Record<string, unknown> : {};
      const deviceId = typeof body.deviceId === 'string' ? body.deviceId.trim() : '';
      if (!deviceId || deviceId.length > 128) {
        throw new Error('Invalid deviceId');
      }
      return `/api/v1/tuya/cloud/devices/${encodeURIComponent(deviceId)}/refresh`;
    },
    (r) => {
      const body = r.body && typeof r.body === 'object' ? r.body as Record<string, unknown> : {};
      return { force: body.force === true };
    }
  );
  registerCloudProxy(
    app,
    deps,
    'POST',
    '/api/cores/:coreId/tuya/cloud/verify',
    () => '/api/v1/tuya/cloud/verify',
    (r) => r.body ?? {}
  );
  registerCloudProxy(
    app,
    deps,
    'GET',
    '/api/cores/:coreId/tuya/cloud/usage',
    () => '/api/v1/tuya/cloud/usage',
    () => undefined
  );
  registerCloudProxy(
    app,
    deps,
    'GET',
    '/api/cores/:coreId/tuya/cloud/status',
    () => '/api/v1/tuya/cloud/status',
    () => undefined
  );
  const req = (r: TracedRequest, name: string) => encodeURIComponent(String(r.params[name] || ''));
  registerCloudProxy(
    app,
    deps,
    'GET',
    '/api/cores/:coreId/tuya/cloud/ir/remotes',
    (r) => `/api/v1/tuya/cloud/ir/remotes?deviceId=${encodeURIComponent(String(r.query.deviceId || ''))}`,
    () => undefined
  );
  registerCloudProxy(
    app,
    deps,
    'POST',
    '/api/cores/:coreId/tuya/cloud/ir/remotes/refresh',
    () => '/api/v1/tuya/cloud/ir/remotes/refresh',
    (r) => r.body ?? {}
  );
  registerCloudProxy(
    app,
    deps,
    'GET',
    '/api/cores/:coreId/tuya/cloud/ir/remotes/:remoteId/keys',
    (r) => `/api/v1/tuya/cloud/ir/remotes/${req(r, 'remoteId')}/keys?deviceId=${encodeURIComponent(String(r.query.deviceId || ''))}`,
    () => undefined
  );
  registerCloudProxy(
    app,
    deps,
    'POST',
    '/api/cores/:coreId/tuya/cloud/ir/remotes/:remoteId/keys/refresh',
    (r) => `/api/v1/tuya/cloud/ir/remotes/${req(r, 'remoteId')}/keys/refresh`,
    (r) => r.body ?? {}
  );
  registerCloudProxy(
    app,
    deps,
    'POST',
    '/api/cores/:coreId/tuya/cloud/ir/remotes/:remoteId/send',
    (r) => `/api/v1/tuya/cloud/ir/remotes/${req(r, 'remoteId')}/send`,
    (r) => r.body ?? {}
  );
  registerCloudProxy(
    app,
    deps,
    'GET',
    '/api/cores/:coreId/tuya/cloud/ir/operations',
    (r) => `/api/v1/tuya/cloud/ir/operations?deviceId=${encodeURIComponent(String(r.query.deviceId || ''))}`,
    () => undefined
  );
  registerCloudProxy(
    app,
    deps,
    'POST',
    '/api/cores/:coreId/tuya/cloud/ir/learn/start',
    () => '/api/v1/tuya/cloud/ir/learn/start',
    (r) => r.body ?? {}
  );
  registerCloudProxy(
    app,
    deps,
    'POST',
    '/api/cores/:coreId/tuya/cloud/ir/learn/check',
    () => '/api/v1/tuya/cloud/ir/learn/check',
    (r) => r.body ?? {}
  );
  registerCloudProxy(
    app,
    deps,
    'POST',
    '/api/cores/:coreId/tuya/cloud/ir/learn/save',
    () => '/api/v1/tuya/cloud/ir/learn/save',
    (r) => r.body ?? {}
  );
  registerCloudProxy(
    app,
    deps,
    'DELETE',
    '/api/cores/:coreId/tuya/cloud/ir/operations/:opId',
    (r) => `/api/v1/tuya/cloud/ir/operations/${req(r, 'opId')}`,
    () => undefined
  );
  registerCloudProxy(
    app,
    deps,
    'POST',
    '/api/cores/:coreId/tuya/cloud/ir/operations/:opId/remediate',
    (r) => `/api/v1/tuya/cloud/ir/operations/${req(r, 'opId')}/remediate`,
    () => ({})
  );
}
