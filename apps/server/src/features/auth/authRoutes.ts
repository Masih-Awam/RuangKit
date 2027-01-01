import crypto from 'node:crypto';
import type { Express, NextFunction, Request, Response } from 'express';
import {
  extractBearer,
  isSameOriginRequest,
  readCookie,
  REFRESH_COOKIE,
  sendProblem,
  type TracedRequest,
} from '../../app/http.ts';
import type { AuthUseCases } from './AuthUseCases.ts';
import type { NexusDeviceManager } from './NexusDeviceManager.ts';
import type { WorkspaceUseCases } from '../workspace/WorkspaceUseCases.ts';
import type { WebSocketGateway } from '../../infrastructure/WebSocketGateway.ts';

const DEVICE_BROWSER_COOKIE = 'ruangkit_device_browser';

export interface AuthRouteDeps {
  auth: Pick<
    AuthUseCases,
    'signInWithNexusIdentity' | 'logout' | 'logoutRefresh' | 'refresh' | 'authenticateBearer' | 'getJwks'
  >;
  nexusDevice?: NexusDeviceManager;
  workspace: Pick<WorkspaceUseCases, 'getOrCreateWorkspace'>;
  webSocketGateway: Pick<WebSocketGateway, 'revokeToken' | 'revokeUser'>;
  publicBaseUrl: string;
  allowedOrigins?: string[];
}

export function registerAuthRoutes(app: Express, deps: AuthRouteDeps): void {
  const {
    auth: authUseCases,
    nexusDevice,
    workspace: workspaceUseCases,
    webSocketGateway,
    publicBaseUrl,
    allowedOrigins = [],
  } = deps;
  const authRateHits = new Map<string, number[]>();
  const MAX_AUTH_RATE_KEYS = 4096;
  const recordRateHit = (key: string, maxHits: number): boolean => {
    const now = Date.now();
    const cutoff = now - 60_000;
    const recent = (authRateHits.get(key) || []).filter((time) => time > cutoff);
    if (recent.length >= maxHits) return false;
    if (authRateHits.has(key)) authRateHits.delete(key);
    authRateHits.set(key, [...recent, now]);
    if (authRateHits.size > MAX_AUTH_RATE_KEYS) {
      for (const [oldKey, times] of authRateHits) {
        if ((times.at(-1) ?? 0) <= cutoff) authRateHits.delete(oldKey);
      }
      while (authRateHits.size > MAX_AUTH_RATE_KEYS) {
        const oldest = authRateHits.keys().next().value;
        if (oldest === undefined) break;
        authRateHits.delete(oldest);
      }
    }
    return true;
  };
  const allowStartAttempt = (req: Request): boolean =>
    recordRateHit(`device-start:${(req.ip || 'unknown').slice(0, 64)}`, 10);
  const allowRefreshAttempt = (req: Request): boolean =>
    recordRateHit(`refresh:${(req.ip || 'unknown').slice(0, 64)}`, 20);
  const allowLogoutAttempt = (req: Request): boolean =>
    recordRateHit(`logout:${(req.ip || 'unknown').slice(0, 64)}`, 60);

  const isSecure = process.env.NODE_ENV === 'production';

  app.get('/.well-known/jwks.json', (_req, res) => {
    res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
    res.type('application/json').json(authUseCases.getJwks());
  });

  app.get('/api/auth/jwks.json', (_req, res) => {
    res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
    res.type('application/json').json(authUseCases.getJwks());
  });

  app.get('/api/auth/status', (_req, res) => {
    const cfg = nexusDevice?.getClient().getConfig();
    res.json({
      mode: 'nexus_device',
      available: Boolean(nexusDevice),
      issuer: cfg?.issuer ?? 'https://masihawam.com/oidc',
      clientId: cfg?.clientId ?? 'ruangkit',
    });
  });

  app.post('/api/auth/device/start', async (req: TracedRequest, res: Response, next: NextFunction) => {
    try {
      if (!isSameOriginRequest(req, publicBaseUrl, allowedOrigins)) {
        sendProblem(req, res, 403, 'Forbidden', 'Cross-origin authentication request rejected.', 'csrf-rejected');
        return;
      }
      if (!allowStartAttempt(req)) {
        res.setHeader('Retry-After', '60');
        sendProblem(req, res, 429, 'Too Many Requests', 'Slow down and try again later.', 'auth-rate-limited');
        return;
      }
      if (!nexusDevice) {
        sendProblem(req, res, 503, 'Service Unavailable', 'Nexus SSO is not configured.', 'nexus-unavailable');
        return;
      }
      let browserSecret = readCookie(req, DEVICE_BROWSER_COOKIE);
      if (!browserSecret || !/^[a-f0-9]{64}$/.test(browserSecret)) {
        browserSecret = crypto.randomBytes(32).toString('hex');
        res.cookie(DEVICE_BROWSER_COOKIE, browserSecret, {
          httpOnly: true,
          sameSite: 'lax',
          secure: isSecure,
          path: '/api/auth',
          maxAge: 30 * 24 * 60 * 60 * 1000,
        });
      }
      const started = await nexusDevice.start(browserSecret);
      res.json(started);
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/auth/device/status', async (req: TracedRequest, res: Response, next: NextFunction) => {
    try {
      if (!isSameOriginRequest(req, publicBaseUrl, allowedOrigins)) {
        sendProblem(req, res, 403, 'Forbidden', 'Cross-origin authentication request rejected.', 'csrf-rejected');
        return;
      }
      if (!nexusDevice) {
        sendProblem(req, res, 503, 'Service Unavailable', 'Nexus SSO is not configured.', 'nexus-unavailable');
        return;
      }
      const browserSecret = readCookie(req, DEVICE_BROWSER_COOKIE);
      const transactionId = typeof req.body?.transactionId === 'string' ? req.body.transactionId.trim() : '';
      if (!browserSecret || !transactionId) {
        sendProblem(req, res, 400, 'Bad Request', 'Valid device pairing session required.', 'invalid-pairing');
        return;
      }
      const poll = await nexusDevice.poll(transactionId, browserSecret);
      if (!poll) {
        sendProblem(req, res, 404, 'Not Found', 'Pairing transaction not found.', 'pairing-not-found');
        return;
      }
      if (poll.status !== 'complete') {
        res.json(poll);
        return;
      }

      const prevRefresh = readCookie(req, REFRESH_COOKIE);
      if (prevRefresh) await authUseCases.logoutRefresh(prevRefresh);
      const prevBearer = extractBearer(req);
      if (prevBearer) {
        const prevSession = await authUseCases.logout(prevBearer);
        webSocketGateway.revokeToken(prevBearer);
        if (prevSession?.userId) webSocketGateway.revokeUser(prevSession.userId);
      }

      const outcome = await authUseCases.signInWithNexusIdentity(poll.identity);
      if (!outcome.ok) {
        sendProblem(req, res, outcome.status, outcome.title, outcome.error, outcome.slug, outcome.fieldErrors);
        return;
      }
      const state = await workspaceUseCases.getOrCreateWorkspace(outcome.user.id);
      res.cookie(REFRESH_COOKIE, outcome.refreshToken, {
        httpOnly: true,
        sameSite: 'lax',
        secure: isSecure,
        path: '/api/auth',
        maxAge: 30 * 24 * 60 * 60 * 1000,
      });
      res.json({
        status: 'complete',
        token: outcome.token,
        tokenType: outcome.tokenType,
        expiresIn: outcome.expiresIn,
        jwksUri: outcome.jwksUri,
        user: outcome.user,
        state,
      });
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/auth/device/cancel', (req: TracedRequest, res: Response) => {
    if (!isSameOriginRequest(req, publicBaseUrl, allowedOrigins)) {
      sendProblem(req, res, 403, 'Forbidden', 'Cross-origin authentication request rejected.', 'csrf-rejected');
      return;
    }
    const browserSecret = readCookie(req, DEVICE_BROWSER_COOKIE);
    const transactionId = typeof req.body?.transactionId === 'string' ? req.body.transactionId.trim() : '';
    if (nexusDevice && browserSecret && transactionId) {
      nexusDevice.cancel(transactionId, browserSecret);
    }
    res.json({ ok: true });
  });

  app.post('/api/auth/register', (req: TracedRequest, res: Response) => {
    sendProblem(
      req,
      res,
      410,
      'Gone',
      'Standalone password registration is retired. Sign in with Masih Awam Nexus.',
      'retired-flow'
    );
  });

  app.post('/api/auth/login', (req: TracedRequest, res: Response) => {
    sendProblem(
      req,
      res,
      410,
      'Gone',
      'Standalone password login is retired. Sign in with Masih Awam Nexus.',
      'retired-flow'
    );
  });

  app.post('/api/auth/logout', async (req: TracedRequest, res: Response, next: NextFunction) => {
    try {
      if (!isSameOriginRequest(req, publicBaseUrl, allowedOrigins)) {
        sendProblem(req, res, 403, 'Forbidden', 'Cross-origin authentication request rejected.', 'csrf-rejected');
        return;
      }
      if (!allowLogoutAttempt(req)) {
        res.setHeader('Retry-After', '60');
        sendProblem(req, res, 429, 'Too Many Requests', 'Slow down and try again later.', 'auth-rate-limited');
        return;
      }
      const token = extractBearer(req);
      const refreshCookie = readCookie(req, REFRESH_COOKIE);
      const session = await authUseCases.logout(token);
      const revokedUserId = (await authUseCases.logoutRefresh(refreshCookie)) ?? session?.userId;
      if (token) webSocketGateway.revokeToken(token);
      if (revokedUserId) webSocketGateway.revokeUser(revokedUserId);
      res.clearCookie(REFRESH_COOKIE, { path: '/api/auth', sameSite: 'lax', secure: isSecure });
      res.json({ ok: true });
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/auth/refresh', async (req: TracedRequest, res: Response, next: NextFunction) => {
    try {
      if (!isSameOriginRequest(req, publicBaseUrl, allowedOrigins)) {
        sendProblem(req, res, 403, 'Forbidden', 'Cross-origin authentication request rejected.', 'csrf-rejected');
        return;
      }
      if (!allowRefreshAttempt(req)) {
        res.setHeader('Retry-After', '60');
        sendProblem(req, res, 429, 'Too Many Requests', 'Slow down and try again later.', 'auth-rate-limited');
        return;
      }
      const refreshCookie = readCookie(req, REFRESH_COOKIE);
      const outcome = await authUseCases.refresh(refreshCookie);
      if (!outcome.ok) {
        res.clearCookie(REFRESH_COOKIE, { path: '/api/auth', sameSite: 'lax', secure: isSecure });
        sendProblem(req, res, outcome.status, outcome.title, outcome.error, outcome.slug);
        return;
      }
      const state = await workspaceUseCases.getOrCreateWorkspace(outcome.user.id);
      res.cookie(REFRESH_COOKIE, outcome.refreshToken, {
        httpOnly: true,
        sameSite: 'lax',
        secure: isSecure,
        path: '/api/auth',
        maxAge: 30 * 24 * 60 * 60 * 1000,
      });
      res.json({
        token: outcome.token,
        tokenType: outcome.tokenType,
        expiresIn: outcome.expiresIn,
        jwksUri: outcome.jwksUri,
        user: outcome.user,
        state,
      });
    } catch (err) {
      next(err);
    }
  });

  app.get('/api/auth/me', async (req: TracedRequest, res: Response) => {
    const user = await authUseCases.authenticateBearer(extractBearer(req));
    if (!user) {
      sendProblem(req, res, 401, 'Unauthorized', 'Valid Bearer token required.', 'unauthorized');
      return;
    }
    res.json({ user });
  });
}
