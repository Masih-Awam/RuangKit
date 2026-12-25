import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express, { type NextFunction, type Request, type Response } from 'express';
import helmet from 'helmet';
import {
  createProblem,
  createTraceparent,
  isValidTraceparent,
  nowIso,
} from './src/domain/standards.ts';
import { AuthUseCases } from './server/application/AuthUseCases.ts';
import { WorkspaceUseCases } from './server/application/WorkspaceUseCases.ts';
import { AppError } from './server/domain/errors.ts';
import { CloudMqttClient } from './server/infrastructure/CloudMqttClient.ts';
import { CoreInstallerService, sanitizeOrigin } from './server/infrastructure/CoreInstallerService.ts';
import { loadServerEnv } from './server/infrastructure/envConfig.ts';
import { GcsInstallerPublisher } from './server/infrastructure/GcsInstallerPublisher.ts';
import { GcsSqliteSync } from './server/infrastructure/GcsSqliteSync.ts';
import { JwksService } from './server/infrastructure/JwksService.ts';
import { buildCloudOpenApiSpec } from './server/infrastructure/openApiSpec.ts';
import {
  SqliteCloudMqttRepository,
  SqliteCoreRepository,
  SqliteSessionRepository,
  SqliteUserRepository,
  SqliteWorkspaceRepository,
} from './server/infrastructure/repositories.ts';
import { RuangKitCoreRegistry } from './server/infrastructure/RuangKitCoreRegistry.ts';
import { openSqliteDatabase } from './server/infrastructure/SqliteDatabase.ts';
import { TraceErrorLogger } from './server/infrastructure/TraceErrorLogger.ts';
import { WebSocketGateway } from './server/infrastructure/WebSocketGateway.ts';

interface TracedRequest extends Request {
  traceparent?: string;
}

const __dirname = path.dirname(fileURLToPath(import.meta.url));

function extractBearer(req: Request): string | undefined {
  const header = req.headers.authorization;
  if (!header || !header.startsWith('Bearer ')) return undefined;
  return header.slice(7).trim();
}

const REFRESH_COOKIE = 'ruangkit_refresh';
function readCookie(req: Request, name: string): string | undefined {
  const raw = req.headers.cookie;
  if (!raw) return undefined;
  for (const part of raw.split(';')) {
    const separator = part.indexOf('=');
    if (separator < 0 || part.slice(0, separator).trim() !== name) continue;
    try { return decodeURIComponent(part.slice(separator + 1).trim()); } catch { return undefined; }
  }
  return undefined;
}

function isSameOriginRequest(req: Request, publicBaseUrl?: string): boolean {
  const origin = req.headers.origin;
  if (!origin) return true;
  try {
    const requestOrigin = publicBaseUrl ? new URL(publicBaseUrl).origin : `${req.protocol}://${req.get('host')}`;
    return new URL(origin).origin === requestOrigin;
  } catch { return false; }
}

function sendProblem(
  req: TracedRequest,
  res: Response,
  status: number,
  title: string,
  detail: string,
  slug: string,
  fieldErrors?: Record<string, string>
): void {
  res
    .status(status)
    .type('application/problem+json')
    .json(
      createProblem(
        status,
        title,
        detail,
        slug,
        req.originalUrl,
        req.traceparent,
        fieldErrors
      )
    );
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
  app.use(helmet({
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

  // Composition Root (Dual-Broker SQLite Persistence + Private GCS Cloud Backup + Multi-Core Gateway)
  const gcsSqliteSync = new GcsSqliteSync({ workspaceRoot: __dirname });
  await gcsSqliteSync.restoreIfMissing(env.dbPath);

  const db = openSqliteDatabase(env.dbPath);
  gcsSqliteSync.startSyncLoop(db, env.dbPath, 5000);
  const traceLogger = new TraceErrorLogger(db);
  const userRepo = new SqliteUserRepository(db);
  const sessionRepo = new SqliteSessionRepository(db);
  const workspaceRepo = new SqliteWorkspaceRepository(db);
  const coreRepo = new SqliteCoreRepository(db);
  const cloudMqttRepo = new SqliteCloudMqttRepository(db);

  const cloudMqttClient = new CloudMqttClient({
    repo: cloudMqttRepo,
    envSeed: {
      brokerUrl: env.cloudMqttUrl,
      username: env.cloudMqttUsername,
      password: env.cloudMqttPassword,
    },
  });

  const coreRegistry = new RuangKitCoreRegistry({
    coreRepo,
    cloudMqttBridge: cloudMqttClient,
  });

  const jwksService = new JwksService(process.env.AUTH_JWKS_PRIVATE_JWK, db);
  const authUseCases = new AuthUseCases(userRepo, sessionRepo, jwksService);
  if (env.bootstrapAdminEmail && env.bootstrapAdminPassword) {
    await authUseCases.bootstrapAdministrator({
      name: env.bootstrapAdminName,
      email: env.bootstrapAdminEmail,
      password: env.bootstrapAdminPassword,
    });
  }
  const workspaceUseCases = new WorkspaceUseCases(
    workspaceRepo,
    userRepo,
    coreRegistry,
    cloudMqttClient
  );
  const wsAllowedOrigins = new Set(env.allowedOrigins);
  try { if (env.publicBaseUrl) wsAllowedOrigins.add(new URL(env.publicBaseUrl).origin); } catch { /* invalid URL is rejected by installer origin handling */ }
  const webSocketGateway = new WebSocketGateway(
    httpServer,
    authUseCases,
    workspaceUseCases,
    traceLogger,
    [...wsAllowedOrigins],
    () => gcsSqliteSync.scheduleSync(db, env.dbPath, 1000)
  );

  // Bridge Cloud MQTT Broker streams -> WorkspaceUseCases
  cloudMqttClient.onStatus(() => {
    workspaceUseCases.handleCloudMqttStatus();
  });
  cloudMqttClient.onCoreState((coreKey, envelope) => {
    workspaceUseCases.handleCloudCoreState(coreKey, envelope);
  });
  cloudMqttClient.onTelemetry((coreKey, batch) => {
    void workspaceUseCases.handleCloudTelemetryBatch(coreKey, batch).catch(() => {
      console.error('Cloud MQTT telemetry batch processing failed.');
    });
  });

  // Bridge multi-Core HTTP/WS streams -> WorkspaceUseCases -> WebSocketGateway
  coreRegistry.onStatus((coreId, status) => {
    workspaceUseCases.handleCoreStatusUpdate(coreId, status);
  });
  coreRegistry.onLog((coreId, entry) => {
    workspaceUseCases.handleCoreLog(coreId, entry);
  });
  coreRegistry.onSnapshot((coreId, snap) => {
    workspaceUseCases.handleCoreSnapshot(coreId, snap);
  });
  coreRegistry.onMqttPacket((coreId, packet) => {
    void workspaceUseCases.handleIncomingMqttPacket(coreId, packet).catch(() => {
      console.error('Core MQTT packet processing failed.');
    });
  });
  coreRegistry.onMqttStatus((coreId) => {
    workspaceUseCases.handleMqttStatusUpdate(coreId);
  });
  coreRegistry.onTuyaLocalData((coreId, evt) => {
    workspaceUseCases.handleTuyaLocalData(coreId, evt);
  });
  coreRegistry.onTuyaLocalConnection((coreId, deviceId, online) => {
    workspaceUseCases.handleTuyaLocalConnectionChange(coreId, deviceId, online);
  });
  coreRegistry.onZigbeeData((coreId, evt) => {
    workspaceUseCases.handleCoreZigbeeData(coreId, evt);
  });

  // W3C Trace Context middleware
  app.use((req: TracedRequest, res: Response, next: NextFunction) => {
    const incoming = req.headers.traceparent;
    const tp = isValidTraceparent(incoming) ? incoming : createTraceparent();
    req.traceparent = tp;
    res.setHeader('traceparent', tp);
    next();
  });

  // Schedule fast Cloud SQLite snapshot after API mutations + RFC 9110 Content-Type 415 enforcement
  app.use('/api', (req: TracedRequest, res: Response, next: NextFunction) => {
    if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) {
      res.on('finish', () => {
        if (res.statusCode < 500) {
          gcsSqliteSync.scheduleSync(db, env.dbPath, 1000);
        }
      });
    }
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
  const gcsPublisher = new GcsInstallerPublisher({ workspaceRoot: __dirname });
  const coreInstaller = new CoreInstallerService(__dirname, {
    publicAssetBaseUrl: gcsPublisher.getPublicBaseUrl(),
  });
  if (gcsPublisher.hasServiceAccount()) {
    void gcsPublisher
      .publishAll(coreInstaller, { cloudMqttUrl: env.cloudMqttUrl })
      .catch(() => {});
  }

  app.get('/.well-known/jwks.json', (_req, res) => {
    res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
    res.type('application/json').json(authUseCases.getJwks());
  });

  app.get('/api/auth/jwks.json', (_req, res) => {
    res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
    res.type('application/json').json(authUseCases.getJwks());
  });

  app.get('/api/openapi.json', (_req, res) => {
    res.type('application/json').json(openApiSpec);
  });

  app.get('/api/health', (_req, res) => {
    res.json({
      status: 'ok',
      timestamp: nowIso(),
    });
  });

  // RuangKitCore Cross-Platform Native Installer & Self-Update Endpoints (Public, No Auth)
  app.use('/api/installer/core', (_req: Request, res: Response, next: NextFunction) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
    next();
  });

  const getRequestOrigin = (req: Request): string => {
    if (env.publicBaseUrl) {
      try {
        const configured = new URL(env.publicBaseUrl);
        if (['http:', 'https:'].includes(configured.protocol) && !configured.username && !configured.password) return configured.origin;
      } catch { /* invalid configuration is ignored */ }
      return '';
    }
    if (process.env.NODE_ENV === 'production') return '';
    const candidate = sanitizeOrigin({ protocol: req.protocol, host: req.headers.host, fallbackPort: env.port });
    if (env.allowedOrigins.includes(candidate)) return candidate;
    if (process.env.NODE_ENV !== 'production' && /^(localhost|127\.0\.0\.1)(:\d+)?$/i.test(req.headers.host || '')) return candidate;
    return '';
  };

  const authRateHits = new Map<string, number[]>();
  const allowAuthAttempt = (req: Request, email: string): boolean => {
    const cutoff = Date.now() - 60_000;
    const keys = [`ip:${req.ip}`, `account:${email.trim().toLowerCase()}`];
    const recentByKey = keys.map((key) => [key, (authRateHits.get(key) || []).filter((time) => time > cutoff)] as const);
    if (recentByKey.some(([, recent]) => recent.length >= 10)) return false;
    for (const [key, recent] of recentByKey) authRateHits.set(key, [...recent, Date.now()]);
    if (authRateHits.size > 10_000) {
      for (const [key, recent] of authRateHits) if (recent.at(-1)! <= cutoff) authRateHits.delete(key);
    }
    return true;
  };

  const installerHits = new Map<string, number[]>();
  app.use('/api/installer/core', (req: TracedRequest, res: Response, next: NextFunction) => {
    const key = req.ip || 'unknown';
    const cutoff = Date.now() - 60_000;
    const recent = (installerHits.get(key) || []).filter((time) => time > cutoff);
    if (recent.length >= 20) {
      sendProblem(req, res, 429, 'Too Many Requests', 'Installer downloads are temporarily rate limited.', 'installer-rate-limited');
      return;
    }
    if (!installerHits.has(key) && installerHits.size >= 4096) {
      for (const [oldKey, timestamps] of installerHits) {
        if (!timestamps.some((time) => time > cutoff)) installerHits.delete(oldKey);
      }
      if (installerHits.size >= 4096) installerHits.delete(installerHits.keys().next().value!);
    }
    recent.push(Date.now());
    installerHits.set(key, recent);
    next();
  });

  app.get('/api/installer/core/manifest', (req: Request, res: Response) => {
    const origin = getRequestOrigin(req);
    const brokerUrl = cloudMqttClient.getStatus().brokerUrl;
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.json(coreInstaller.getManifest(origin, brokerUrl));
  });

  app.get('/api/installer/core/install.sh', (req: TracedRequest, res: Response, next: NextFunction) => {
    try {
      const origin = getRequestOrigin(req);
      const brokerUrl = cloudMqttClient.getStatus().brokerUrl;
      const script = coreInstaller.renderInstallScript('sh', origin, brokerUrl);
      res.setHeader('Cache-Control', 'no-cache');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      if (req.query.download === '1') {
        res.setHeader('Content-Disposition', 'attachment; filename="install-ruangkit-core.sh"');
      }
      res.type('text/x-shellscript; charset=utf-8').send(script);
    } catch (err) {
      next(err);
    }
  });

  app.get('/api/installer/core/install.ps1', (req: TracedRequest, res: Response, next: NextFunction) => {
    try {
      const origin = getRequestOrigin(req);
      const brokerUrl = cloudMqttClient.getStatus().brokerUrl;
      const script = coreInstaller.renderInstallScript('ps1', origin, brokerUrl);
      res.setHeader('Cache-Control', 'no-cache');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      if (req.query.download === '1') {
        res.setHeader('Content-Disposition', 'attachment; filename="install-ruangkit-core.ps1"');
      }
      res.type('text/plain; charset=utf-8').send(script);
    } catch (err) {
      next(err);
    }
  });

  app.get('/api/installer/core/bundle', async (req: TracedRequest, res: Response, next: NextFunction) => {
    try {
      const format = req.query.format === 'zip' ? 'zip' : 'tar.gz';
      const archive = await coreInstaller.buildCoreBundleAsync(format);
      res.setHeader('Cache-Control', 'no-cache');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Content-Disposition', `attachment; filename="${archive.filename}"`);
      res.type(archive.contentType).send(archive.buffer);
    } catch (err) {
      next(err);
    }
  });

  app.get('/api/installer/core/binary/:asset', (req: TracedRequest, res: Response) => {
    const asset = String(req.params.asset).trim();
    const resolved = coreInstaller.resolveBinaryAsset(asset);
    if (!resolved) {
      sendProblem(
        req,
        res,
        404,
        'Binary Not Found',
        'Prebuilt binary is not hosted for this platform yet. Use the installer script or source bundle.',
        'installer-binary-not-found'
      );
      return;
    }
    res.setHeader('Cache-Control', 'public, max-age=300');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Disposition', `attachment; filename="${asset}"`);
    res.type('application/octet-stream').sendFile(resolved);
  });

  app.get('/api/installer/core/package/:packageId', async (req: TracedRequest, res: Response, next: NextFunction) => {
    try {
      const packageId = String(req.params.packageId).trim();
      const origin = getRequestOrigin(req);
      const brokerUrl = cloudMqttClient.getStatus().brokerUrl;
      const pkg = await coreInstaller.buildClickablePackageAsync(packageId, origin, brokerUrl);
      if (!pkg) {
        sendProblem(
          req,
          res,
          404,
          'Installer Not Found',
          'Installer package is not available for this platform.',
          'installer-package-not-found'
        );
        return;
      }
      res.setHeader('Cache-Control', 'no-cache');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Content-Disposition', `attachment; filename="${pkg.filename}"`);
      if (pkg.kind === 'file') {
        res.type(pkg.contentType).sendFile(pkg.filePath);
        return;
      }
      res.type(pkg.contentType).send(pkg.buffer);
    } catch (err) {
      next(err);
    }
  });

  // Auth HTTP Endpoints (RFC 6750 Bearer; RFC 9457 Problem Details + 422 fieldErrors)
  app.post('/api/auth/register', async (req: TracedRequest, res: Response) => {
    const body = req.body;
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      sendProblem(req, res, 422, 'Unprocessable Content', 'Name, email, and password required.', 'validation-error', {
        name: 'Name required.',
        email: 'Email required.',
        password: 'Password required.',
      });
      return;
    }
    const name = typeof body.name === 'string' ? body.name : '';
    const email = typeof body.email === 'string' ? body.email : '';
    const password = typeof body.password === 'string' ? body.password : '';
    if (!allowAuthAttempt(req, email)) {
      sendProblem(req, res, 429, 'Too Many Requests', 'Slow down and try again later.', 'auth-rate-limited');
      return;
    }
    const result = await authUseCases.register({ name, email, password });
    if (!result.ok) {
      sendProblem(req, res, result.status, result.title, result.error, result.slug, result.fieldErrors);
      return;
    }
    authUseCases.logoutRefresh(readCookie(req, REFRESH_COOKIE));
    res.cookie(REFRESH_COOKIE, result.refreshToken, {
      httpOnly: true, secure: process.env.NODE_ENV === 'production', sameSite: 'lax',
      path: '/api/auth', maxAge: 30 * 24 * 60 * 60 * 1000,
    });
    res.status(201).json({
      token: result.token,
      tokenType: result.tokenType,
      expiresIn: result.expiresIn,
      jwksUri: result.jwksUri,
      user: result.user,
      state: workspaceUseCases.getOrCreateWorkspace(result.user.id),
    });
  });

  app.post('/api/auth/login', async (req: TracedRequest, res: Response) => {
    const body = req.body;
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      sendProblem(req, res, 422, 'Unprocessable Content', 'Email and password required.', 'validation-error', {
        email: 'Email required.',
        password: 'Password required.',
      });
      return;
    }
    const email = typeof body.email === 'string' ? body.email : '';
    const password = typeof body.password === 'string' ? body.password : '';
    if (!allowAuthAttempt(req, email)) {
      sendProblem(req, res, 429, 'Too Many Requests', 'Slow down and try again later.', 'auth-rate-limited');
      return;
    }
    const result = await authUseCases.login({ email, password });
    if (!result.ok) {
      sendProblem(req, res, result.status, result.title, result.error, result.slug, result.fieldErrors);
      return;
    }
    authUseCases.logoutRefresh(readCookie(req, REFRESH_COOKIE));
    res.cookie(REFRESH_COOKIE, result.refreshToken, {
      httpOnly: true, secure: process.env.NODE_ENV === 'production', sameSite: 'lax',
      path: '/api/auth', maxAge: 30 * 24 * 60 * 60 * 1000,
    });
    res.json({
      token: result.token,
      tokenType: result.tokenType,
      expiresIn: result.expiresIn,
      jwksUri: result.jwksUri,
      user: result.user,
      state: workspaceUseCases.getOrCreateWorkspace(result.user.id),
    });
  });

  app.post('/api/auth/logout', (req, res) => {
    if (!isSameOriginRequest(req, env.publicBaseUrl)) {
      sendProblem(req, res, 403, 'Forbidden', 'Cross-origin authentication request rejected.', 'csrf-rejected');
      return;
    }
    const token = extractBearer(req);
    authUseCases.logout(token);
    authUseCases.logoutRefresh(readCookie(req, REFRESH_COOKIE));
    res.clearCookie(REFRESH_COOKIE, { httpOnly: true, secure: process.env.NODE_ENV === 'production', sameSite: 'lax', path: '/api/auth' });
    if (token) webSocketGateway.revokeToken(token);
    res.json({ ok: true });
  });

  app.post('/api/auth/refresh', (req: TracedRequest, res: Response) => {
    if (!isSameOriginRequest(req, env.publicBaseUrl)) {
      sendProblem(req, res, 403, 'Forbidden', 'Cross-origin authentication request rejected.', 'csrf-rejected');
      return;
    }
    const result = authUseCases.refresh(readCookie(req, REFRESH_COOKIE));
    if (!result.ok) {
      res.clearCookie(REFRESH_COOKIE, { httpOnly: true, secure: process.env.NODE_ENV === 'production', sameSite: 'lax', path: '/api/auth' });
      sendProblem(req, res, result.status, result.title, result.error, result.slug);
      return;
    }
    res.cookie(REFRESH_COOKIE, result.refreshToken, {
      httpOnly: true, secure: process.env.NODE_ENV === 'production', sameSite: 'lax',
      path: '/api/auth', maxAge: 30 * 24 * 60 * 60 * 1000,
    });
    res.setHeader('Cache-Control', 'no-store');
    res.json({ token: result.token, tokenType: result.tokenType, expiresIn: result.expiresIn,
      jwksUri: result.jwksUri, user: result.user, state: workspaceUseCases.getOrCreateWorkspace(result.user.id) });
  });

  app.get('/api/auth/me', (req: TracedRequest, res: Response) => {
    const user = authUseCases.authenticateBearer(extractBearer(req));
    if (!user) {
      sendProblem(req, res, 401, 'Unauthorized', 'Valid Bearer token required.', 'unauthorized');
      return;
    }
    res.json({ user });
  });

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

  // Central HTTP 5xx Error Masker + W3C Trace Recorder
  app.use((err: unknown, req: TracedRequest, res: Response, _next: NextFunction) => {
    const tp = req.traceparent!;
    if (err instanceof AppError && err.status < 500) {
      sendProblem(req, res, err.status, err.title, err.detail, err.slug, err.fieldErrors);
      return;
    }
    const status = err instanceof AppError && err.status >= 500 ? err.status : 500;
    traceLogger.record({
      status,
      traceparent: tp,
      source: 'http',
      location: `${req.method} ${req.originalUrl}`,
      error: err,
    });
    sendProblem(req, res, status, 'Server Error', '', 'internal-error');
  });

  // Vite dev middleware or static production build
  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(__dirname, 'dist');
    app.use(express.static(distPath));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  httpServer.listen(env.port, '0.0.0.0', () => {
    console.log(`RuangKit gateway listening on http://0.0.0.0:${env.port} (WS /ws, DB ${env.dbPath})`);
  });

  const shutdown = () => {
    cloudMqttClient.close();
    webSocketGateway.close();
    coreRegistry.closeAll();
    const finish = () => {
      try {
        db.close();
      } catch {
        // ignore
      }
      process.exit(0);
    };
    const safetyTimer = setTimeout(finish, 4000);
    safetyTimer.unref?.();
    httpServer.close(() => {
      void gcsSqliteSync
        .stopAndFlush(db, env.dbPath)
        .catch(() => {})
        .finally(finish);
    });
    httpServer.closeAllConnections?.();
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
    shutdown,
  };
}

if (!process.env.VITEST) {
  void startServer();
}
