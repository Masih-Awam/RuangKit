import crypto from 'node:crypto';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express, { type NextFunction, type Request, type Response } from 'express';
import helmet from 'helmet';
import {
  createTraceparent,
  extractFullTraceId,
  extractSpanId,
  isValidTraceparent,
  nowIso,
} from '@ruangkit/contracts';
import { AuthUseCases } from './features/auth/AuthUseCases.ts';
import { registerAuthRoutes } from './features/auth/authRoutes.ts';
import { NexusOidcClient } from './features/auth/NexusOidcClient.ts';
import { NexusDeviceManager } from './features/auth/NexusDeviceManager.ts';
import { registerWorkspaceRoutes } from './features/workspace/workspaceRoutes.ts';
import { registerSystemRoutes } from './app/systemRoutes.ts';
import { hasUnsafeJsonShape, sendProblem, type TracedRequest } from './app/http.ts';
import { registerInstallerRoutes } from './features/installer/installerRoutes.ts';
import { registerCoreRoutes, registerTuyaCloudRoutes, registerTuyaIrRoutes } from './features/core/coreRoutes.ts';
import { registerHistoryRoutes } from './features/history/historyRoutes.ts';
import { registerObservabilityRoutes } from './features/observability/observabilityRoutes.ts';
import { PostgresHistoryRepository } from './infrastructure/PostgresHistoryRepository.ts';
import { ObservabilityRepository } from './infrastructure/observability/ObservabilityRepository.ts';
import { ObservabilityService } from './infrastructure/observability/ObservabilityService.ts';
import { getTraceContext, resolveTraceScope, runWithTraceContext } from './infrastructure/observability/ObservabilityContext.ts';
import { toRouteTemplate } from './infrastructure/observability/redaction.ts';
import { WorkspaceUseCases } from './features/workspace/WorkspaceUseCases.ts';
import { AppError } from './domain/errors.ts';
import { CloudMqttManager } from './infrastructure/CloudMqttManager.ts';
import { CoreInstallerService } from './features/installer/CoreInstallerService.ts';
import { loadServerEnv } from './infrastructure/envConfig.ts';
import { GcsInstallerPublisher } from './features/installer/GcsInstallerPublisher.ts';
import { JwksService } from './infrastructure/JwksService.ts';
import { buildCloudOpenApiSpec } from './infrastructure/openApiSpec.ts';
import { resolvePostgresConfig } from './infrastructure/PostgresConfig.ts';
import { PostgresDatabase } from './infrastructure/PostgresDatabase.ts';
import { ALL_MIGRATIONS } from './infrastructure/migrations/index.ts';
import {
  PostgresCloudMqttRepository,
  PostgresCoreRepository,
  PostgresSessionRepository,
  PostgresUserRepository,
  PostgresWorkspaceRepository,
} from './infrastructure/PostgresRepositories.ts';
import { SecretStore } from './infrastructure/SecretStore.ts';
import { RuangKitCoreRegistry } from './infrastructure/RuangKitCoreRegistry.ts';
import { TraceErrorLogger } from './infrastructure/TraceErrorLogger.ts';
import { WebSocketGateway } from './infrastructure/WebSocketGateway.ts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const workspaceRoot = path.resolve(__dirname, '../../..');
const webRoot = path.resolve(workspaceRoot, 'apps/web');

export function createShutdownHandler(deps: {
  httpServer: Pick<http.Server, 'close' | 'closeAllConnections'>;
  db: Pick<PostgresDatabase, 'close'>;
  historyRepo?: Pick<PostgresHistoryRepository, 'shutdown' | 'flushCompletedHours'>;
  workspaceUseCases?: Pick<WorkspaceUseCases, 'stopScheduler'>;
  cloudMqttClient?: Pick<CloudMqttManager, 'close'>;
  webSocketGateway?: Pick<WebSocketGateway, 'close'>;
  coreRegistry?: Pick<RuangKitCoreRegistry, 'closeAll'>;
  onShuttingDown?: () => void;
  exit?: (code: number) => void;
  deadlineMs?: number;
  flushLimitMs?: number;
}): () => void {
  let started = false;
  const deadlineMs = deps.deadlineMs ?? 4000;
  const flushLimitMs = deps.flushLimitMs ?? 1500;
  const exit = deps.exit ?? ((code: number) => process.exit(code));

  return () => {
    if (started) return;
    started = true;
    deps.onShuttingDown?.();
    const deadlineAt = Date.now() + deadlineMs;
    let exited = false;
    const exitOnce = (code: number) => {
      if (exited) return;
      exited = true;
      clearTimeout(deadlineTimer);
      exit(code);
    };
    const deadlineTimer = setTimeout(() => {
      console.error('Graceful shutdown deadline exceeded; forcing exit.');
      exitOnce(1);
    }, deadlineMs);
    deadlineTimer.unref?.();

    deps.historyRepo?.shutdown();
    deps.workspaceUseCases?.stopScheduler();
    deps.cloudMqttClient?.close();
    deps.webSocketGateway?.close();
    deps.coreRegistry?.closeAll();

    let drainStarted = false;
    const drainAndExit = async () => {
      if (drainStarted) return;
      drainStarted = true;
      let clean = true;
      const remaining = () => Math.max(1, deadlineAt - Date.now());
      try {
        if (deps.historyRepo) {
          const flushLimit = Math.min(flushLimitMs, remaining());
          let flushTimer: ReturnType<typeof setTimeout> | undefined;
          const flushed = await Promise.race([
            deps.historyRepo.flushCompletedHours().then(() => true).catch(() => false),
            new Promise<boolean>((resolve) => {
              flushTimer = setTimeout(() => resolve(false), flushLimit);
              flushTimer.unref?.();
            }),
          ]);
          if (flushTimer) clearTimeout(flushTimer);
          if (!flushed) clean = false;
        }
        let dbTimer: ReturnType<typeof setTimeout> | undefined;
        const dbClosed = await Promise.race([
          deps.db.close().then(() => true).catch((err) => {
            console.error('Database pool close failed:', err instanceof Error ? err.message : String(err));
            return false;
          }),
          new Promise<boolean>((resolve) => {
            dbTimer = setTimeout(() => resolve(false), remaining());
            dbTimer.unref?.();
          }),
        ]);
        if (dbTimer) clearTimeout(dbTimer);
        if (!dbClosed) clean = false;
      } finally {
        exitOnce(clean ? 0 : 1);
      }
    };

    deps.httpServer.close(() => {
      void drainAndExit();
    });
    deps.httpServer.closeAllConnections?.();
  };
}

export async function startServer() {
  const env = loadServerEnv();
  if (process.env.NODE_ENV === 'production') {
    if (!env.publicBaseUrl) throw new Error('PUBLIC_BASE_URL must be configured in production.');
    const configured = new URL(env.publicBaseUrl);
    if (configured.protocol !== 'https:' || configured.username || configured.password) {
      throw new Error('PUBLIC_BASE_URL must be an HTTPS origin without credentials in production.');
    }
  }
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', env.trustedProxy);
  app.use(helmet({
    referrerPolicy: { policy: 'no-referrer' },
    contentSecurityPolicy: { directives: {
      defaultSrc: ["'self'"], frameAncestors: ["'none'"], objectSrc: ["'none'"],
      scriptSrc: ["'self'", "'unsafe-inline'"], styleSrc: ["'self'", "'unsafe-inline'"],
      imgSrc: ["'self'", 'data:', 'blob:'], connectSrc: ["'self'", 'ws:', 'wss:'],
      upgradeInsecureRequests: null,
    } },
  }));
  app.use('/api', (_req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    next();
  });
  const httpServer = http.createServer(app);

  // Composition Root (PostgreSQL + TimescaleDB Persistence + Multi-Core Gateway)
  // Run a single backend process per deployment; scheduler and WS state are in-process.
  const pgConfig = resolvePostgresConfig();
  const db = new PostgresDatabase(pgConfig);
  let cloudMqttClient: CloudMqttManager | undefined;
  let coreRegistry: RuangKitCoreRegistry | undefined;
  let webSocketGateway: WebSocketGateway | undefined;
  let workspaceUseCases: WorkspaceUseCases | undefined;
  let historyRepo: PostgresHistoryRepository | undefined;
  let observabilityService: ObservabilityService | undefined;
  let shuttingDown = false;
  let signingReady = false;

  try {
  await db.runMigrations(ALL_MIGRATIONS);

  const secrets = new SecretStore();
  const observabilityRepo = new ObservabilityRepository(db);
  const rawSampleRate = Number(process.env.OBSERVABILITY_SAMPLE_RATE ?? '1');
  observabilityService = new ObservabilityService({
    repo: observabilityRepo,
    sampleRate: Number.isFinite(rawSampleRate) ? rawSampleRate : 1,
  });
  const traceLogger = new TraceErrorLogger(db, observabilityService);
  const userRepo = new PostgresUserRepository(db);
  const sessionRepo = new PostgresSessionRepository(db);
  const workspaceRepo = new PostgresWorkspaceRepository(db);
  const coreRepo = new PostgresCoreRepository(db, secrets);
  const cloudMqttRepo = new PostgresCloudMqttRepository(db, secrets);

  cloudMqttClient = new CloudMqttManager({
    repo: cloudMqttRepo,
    envSeed: {
      brokerUrl: env.cloudMqttUrl,
      username: env.cloudMqttUsername,
      password: env.cloudMqttPassword,
    },
  });
  await cloudMqttClient.init();

  coreRegistry = new RuangKitCoreRegistry({
    coreRepo,
    cloudMqttBridge: cloudMqttClient,
  });
  await coreRegistry.init();

  const jwksService = await JwksService.create(process.env.AUTH_JWKS_PRIVATE_JWK, db, secrets);
  signingReady = true;
  const authUseCases = new AuthUseCases(userRepo, sessionRepo, jwksService, {
    allowPublicRegistration: env.allowPublicRegistration,
  });
  if (env.bootstrapAdminEmail && env.bootstrapAdminPassword) {
    await authUseCases.bootstrapAdministrator({
      name: env.bootstrapAdminName,
      email: env.bootstrapAdminEmail,
      password: env.bootstrapAdminPassword,
    });
  }
  historyRepo = new PostgresHistoryRepository(db);
  workspaceUseCases = new WorkspaceUseCases(
    workspaceRepo,
    userRepo,
    coreRegistry,
    cloudMqttClient,
    historyRepo
  );
  const wsAllowedOrigins = new Set(env.allowedOrigins);
  try { if (env.publicBaseUrl) wsAllowedOrigins.add(new URL(env.publicBaseUrl).origin); } catch { /* invalid URL is rejected by installer origin handling */ }
  webSocketGateway = new WebSocketGateway(
    httpServer,
    authUseCases,
    workspaceUseCases,
    traceLogger,
    [...wsAllowedOrigins],
    workspaceRepo,
    process.env.NODE_ENV !== 'production' ? ['/__vite_hmr'] : []
  );

  const guardIngress = (location: string, op: Promise<unknown>) => {
    void op.catch((err) => {
      traceLogger.record({ status: 500, traceparent: createTraceparent(), source: 'ws', location, error: err });
    });
  };

  // Bridge Cloud MQTT Broker streams -> WorkspaceUseCases
  cloudMqttClient.onStatus((_status, workspaceId) => {
    guardIngress('ingress:cloud_mqtt_status', workspaceUseCases!.handleCloudMqttStatus(workspaceId));
  });
  cloudMqttClient.onCoreState((coreKey, envelope, workspaceId) => {
    guardIngress('ingress:cloud_core_state', workspaceUseCases!.handleCloudCoreState(coreKey, envelope, workspaceId));
  });
  cloudMqttClient.onTelemetry((coreKey, batch, workspaceId) => {
    guardIngress('ingress:cloud_telemetry', workspaceUseCases!.handleCloudTelemetryBatch(coreKey, batch, workspaceId));
  });

  // Bridge multi-Core HTTP/WS streams -> WorkspaceUseCases -> WebSocketGateway
  coreRegistry.onStatus((coreId, status) => {
    guardIngress('ingress:core_status', workspaceUseCases!.handleCoreStatusUpdate(coreId, status));
  });
  coreRegistry.onLog((coreId, entry) => {
    guardIngress('ingress:core_log', workspaceUseCases!.handleCoreLog(coreId, entry));
  });
  coreRegistry.onSnapshot((coreId, snap) => {
    guardIngress('ingress:core_snapshot', workspaceUseCases!.handleCoreSnapshot(coreId, snap));
  });
  coreRegistry.onMqttPacket((coreId, packet) => {
    guardIngress('ingress:mqtt_packet', workspaceUseCases!.handleIncomingMqttPacket(coreId, packet));
  });
  coreRegistry.onMqttStatus((coreId) => {
    guardIngress('ingress:mqtt_status', workspaceUseCases!.handleMqttStatusUpdate(coreId));
  });
  coreRegistry.onTuyaLocalData((coreId, evt) => {
    guardIngress('ingress:tuya_local_data', workspaceUseCases!.handleTuyaLocalData(coreId, evt));
  });
  coreRegistry.onTuyaLocalConnection((coreId, deviceId, online) => {
    guardIngress('ingress:tuya_local_conn', workspaceUseCases!.handleTuyaLocalConnectionChange(coreId, deviceId, online));
  });
  coreRegistry.onZigbeeData((coreId, evt) => {
    guardIngress('ingress:zigbee_data', workspaceUseCases!.handleCoreZigbeeData(coreId, evt));
  });

  // W3C Trace Context middleware + measured HTTP span
  app.use((req: TracedRequest, res: Response, next: NextFunction) => {
    const incoming = req.headers.traceparent;
    const hasValidIncoming = isValidTraceparent(incoming);
    const incomingParentSpanId = hasValidIncoming ? extractSpanId(incoming) : undefined;
    const traceId = hasValidIncoming ? extractFullTraceId(incoming) : crypto.randomBytes(16).toString('hex');
    const spanId = crypto.randomBytes(8).toString('hex');
    const tp = `00-${traceId}-${spanId}-01`;
    req.traceparent = tp;
    res.setHeader('traceparent', tp);
    const requestId = crypto.randomUUID();
    const startedAt = nowIso();
    const startPerf = performance.now();

    runWithTraceContext(
      { traceId, traceparent: tp, spanId, requestId, scope: 'operator' },
      () => {
        res.on('finish', () => {
          const reqPath = req.path || '';
          const isApi = reqPath.startsWith('/api/');
          if (!isApi) return;
          if (reqPath === '/api/health' || reqPath === '/api/ready') return;
          if (reqPath.startsWith('/api/observability/') && req.method === 'GET' && res.statusCode < 400) return;

          const ctx = getTraceContext();
          const status = res.statusCode >= 500 ? 'error' : 'ok';
          const rawRoute = typeof req.route?.path === 'string' ? `${req.baseUrl || ''}${req.route.path}` : reqPath;
          const routeTemplate = toRouteTemplate(rawRoute, 200);
          const durationMs = Math.max(0, Math.round(performance.now() - startPerf));
          const workspaceId = ctx?.workspaceId;
          const actorUserId = ctx?.actorUserId;
          const scope = resolveTraceScope(ctx?.scope, workspaceId, actorUserId);

          observabilityService?.recordSpan({
            spanId,
            ...(incomingParentSpanId ? { parentSpanId: incomingParentSpanId } : {}),
            traceId,
            traceparent: tp,
            workspaceId,
            actorUserId,
            scope,
            kind: 'http',
            name: `${req.method} ${routeTemplate}`,
            status,
            statusCode: res.statusCode,
            startedAt,
            endedAt: nowIso(),
            durationMs,
            attributes: { method: req.method, routeTemplate, status: res.statusCode },
          });
        });
        next();
      }
    );
  });

  // RFC 9110 Content-Type 415 enforcement for JSON API mutations
  app.use('/api', (req: TracedRequest, res: Response, next: NextFunction) => {
    if (!['POST', 'PUT', 'PATCH'].includes(req.method)) {
      next();
      return;
    }
    const contentLength = Number(req.headers['content-length'] || 0);
    if (['/auth/logout', '/auth/refresh'].includes(req.path) && contentLength === 0) {
      next();
      return;
    }
    const contentType = String(req.headers['content-type'] || '').toLowerCase();
    if (!contentType.includes('application/json')) {
      sendProblem(
        req,
        res,
        415,
        'Unsupported Media Type',
        'Content-Type must be application/json (RFC 9110).',
        'unsupported-media-type'
      );
      return;
    }
    next();
  });

  app.use(express.json({ limit: '512kb' }));
  app.use((req: TracedRequest, res: Response, next: NextFunction) => {
    if (req.body !== undefined && hasUnsafeJsonShape(req.body)) {
      sendProblem(req, res, 400, 'Bad Request', 'Request payload contains disallowed keys or excessive nesting.', 'invalid-payload');
      return;
    }
    next();
  });

  // Malformed JSON (RFC 8259 -> HTTP 400)
  app.use((err: unknown, req: TracedRequest, res: Response, next: NextFunction) => {
    if (err && typeof err === 'object' && 'type' in err && (err as { type?: string }).type === 'entity.parse.failed') {
      sendProblem(req, res, 400, 'Bad Request', 'Malformed JSON body (RFC 8259).', 'malformed-json');
      return;
    }
    if (err && typeof err === 'object' && 'type' in err && (err as { type?: string }).type === 'entity.too.large') {
      sendProblem(req, res, 413, 'Payload Too Large', 'JSON request body exceeds the 512 KiB limit.', 'payload-too-large');
      return;
    }
    next(err);
  });

  const openApiSpec = buildCloudOpenApiSpec();
  const gcsPublisher = new GcsInstallerPublisher({ workspaceRoot });
  const explicitAssetBase = process.env.CORE_INSTALLER_ASSET_BASE_URL?.trim() || '';
  const coreInstaller = new CoreInstallerService(workspaceRoot, {
    publicAssetBaseUrl: explicitAssetBase || (gcsPublisher.hasServiceAccount() ? gcsPublisher.getPublicBaseUrl() : ''),
  });
  if (gcsPublisher.hasServiceAccount()) {
    void gcsPublisher
      .publishAll(coreInstaller, { cloudMqttUrl: env.cloudMqttUrl })
      .catch(() => {});
  }

  const nexusDevice = new NexusDeviceManager(new NexusOidcClient());

  registerAuthRoutes(app, {
    auth: authUseCases,
    nexusDevice,
    workspace: workspaceUseCases,
    webSocketGateway,
    publicBaseUrl: env.publicBaseUrl,
    allowedOrigins: env.allowedOrigins,
  });
  registerWorkspaceRoutes(app, {
    authenticateBearer: (token) => authUseCases.authenticateBearer(token),
    workspaceRepo,
    webSocketGateway,
    publicBaseUrl: env.publicBaseUrl,
    allowedOrigins: env.allowedOrigins,
  });
  registerSystemRoutes(app, openApiSpec, {
    isShuttingDown: () => shuttingDown,
    isSigningReady: () => signingReady,
    checkDatabaseReady: () => db.healthCheck(),
  });
  registerInstallerRoutes(app, {
    env,
    coreInstaller,
    cloudMqttBrokerUrl: () => env.cloudMqttUrl ?? '',
  });
  registerCoreRoutes(app, { auth: authUseCases, coreRegistry, traceLogger, workspaceRepo });
  registerTuyaIrRoutes(app, { auth: authUseCases, coreRegistry, traceLogger, workspaceRepo });
  registerTuyaCloudRoutes(app, { auth: authUseCases, coreRegistry, traceLogger, workspaceRepo });
  registerHistoryRoutes(app, {
    authenticateBearer: (token) => authUseCases.authenticateBearer(token),
    historyRepo,
    workspaceRepo,
    traceLogger,
  });
  registerObservabilityRoutes(app, {
    authenticateBearer: (token) => authUseCases.authenticateBearer(token),
    workspaceRepo,
    observabilityRepo,
    observabilityService,
    coreRegistry,
  });

  // Central HTTP 5xx Error Masker + W3C Trace Recorder
  app.use((err: unknown, req: TracedRequest, res: Response, _next: NextFunction) => {
    const tp = req.traceparent!;
    const ctx = getTraceContext();
    if (err instanceof AppError && err.status < 500) {
      sendProblem(req, res, err.status, err.title, err.detail, err.slug, err.fieldErrors, {
        ...(err.errorCode ? { errorCode: err.errorCode } : {}),
        ...(err.stage ? { stage: err.stage } : {}),
        ...(typeof err.retryable === 'boolean' ? { retryable: err.retryable } : {}),
      });
      return;
    }
    const status = err instanceof AppError && err.status >= 500 ? err.status : 500;
    const rawRoute = typeof req.route?.path === 'string' ? `${req.baseUrl || ''}${req.route.path}` : req.path;
    const routeTemplate = toRouteTemplate(rawRoute || req.originalUrl, 200);
    const errScope = resolveTraceScope(ctx?.scope, ctx?.workspaceId, ctx?.actorUserId);
    traceLogger.record({
      status,
      traceparent: tp,
      source: 'http',
      location: `${req.method} ${routeTemplate || req.originalUrl}`,
      error: err,
      userId: ctx?.actorUserId,
      workspaceId: ctx?.workspaceId,
      scope: errScope,
      method: req.method,
      routeTemplate,
    });
    sendProblem(req, res, status, 'Server Error', '', 'internal-error');
  });

  // Vite dev middleware or static production build
  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      root: webRoot,
      configFile: path.resolve(webRoot, 'vite.config.ts'),
      server: {
        middlewareMode: true,
        ws: { server: httpServer, path: '/__vite_hmr' },
      } as Record<string, unknown>,
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(webRoot, 'dist');
    app.use(express.static(distPath));
    app.get('/{*splat}', (_req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  httpServer.listen(env.port, '0.0.0.0', () => {
    console.log(`RuangKit gateway listening on http://0.0.0.0:${env.port} (WS /ws, DB PostgreSQL)`);
  });

  workspaceUseCases.startScheduler();
  historyRepo.startFlushTimer(60_000);

  const rawShutdown = createShutdownHandler({
    httpServer,
    db,
    historyRepo,
    workspaceUseCases,
    cloudMqttClient,
    webSocketGateway,
    coreRegistry,
    onShuttingDown: () => {
      shuttingDown = true;
    },
  });
  const shutdown = async () => {
    await observabilityService?.close().catch(() => {});
    await rawShutdown();
  };
  process.once('SIGINT', shutdown);
  process.once('SIGTERM', shutdown);

  return {
    app,
    httpServer,
    db,
    coreRegistry,
    cloudMqttClient,
    webSocketGateway,
    workspaceUseCases,
    traceLogger,
    observabilityService,
    shutdown,
  };
  } catch (err) {
    shuttingDown = true;
    await observabilityService?.close().catch(() => {});
    historyRepo?.shutdown();
    workspaceUseCases?.stopScheduler();
    webSocketGateway?.close();
    coreRegistry?.closeAll();
    cloudMqttClient?.close();
    httpServer.close();
    await db.close().catch(() => {});
    throw err;
  }
}

if (!process.env.VITEST) {
  void startServer().catch((err) => {
    console.error('Server startup failed:', err instanceof Error ? err.message : String(err));
    process.exit(1);
  });
}
