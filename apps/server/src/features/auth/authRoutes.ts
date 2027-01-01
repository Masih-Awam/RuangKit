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
import type { WorkspaceUseCases } from '../workspace/WorkspaceUseCases.ts';
import type { WebSocketGateway } from '../../infrastructure/WebSocketGateway.ts';

export interface AuthRouteDeps {
  auth: Pick<AuthUseCases, 'register' | 'login' | 'logout' | 'logoutRefresh' | 'refresh' | 'authenticateBearer' | 'getJwks'>;
  workspace: Pick<WorkspaceUseCases, 'getOrCreateWorkspace'>;
  webSocketGateway: Pick<WebSocketGateway, 'revokeToken' | 'revokeUser'>;
  publicBaseUrl: string;
  allowedOrigins?: string[];
}

export function registerAuthRoutes(app: Express, deps: AuthRouteDeps): void {
  const { auth: authUseCases, workspace: workspaceUseCases, webSocketGateway, publicBaseUrl, allowedOrigins = [] } = deps;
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
  const allowAuthAttempt = (req: Request, email: string): boolean => {
    const ipKey = `ip:${(req.ip || 'unknown').slice(0, 64)}`;
    const acctKey = `account:${email.trim().toLowerCase().slice(0, 128)}`;
    return recordRateHit(ipKey, 10) && recordRateHit(acctKey, 10);
  };
  const allowRefreshAttempt = (req: Request): boolean => {
    return recordRateHit(`refresh:${(req.ip || 'unknown').slice(0, 64)}`, 20);
  };
  const allowLogoutAttempt = (req: Request): boolean => {
    return recordRateHit(`logout:${(req.ip || 'unknown').slice(0, 64)}`, 60);
  };

  app.get('/.well-known/jwks.json', (_req, res) => {
    res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
    res.type('application/json').json(authUseCases.getJwks());
  });

  app.get('/api/auth/jwks.json', (_req, res) => {
    res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
    res.type('application/json').json(authUseCases.getJwks());
  });

  // Auth HTTP Endpoints (RFC 6750 Bearer; RFC 9457 Problem Details + 422 fieldErrors)
  app.post('/api/auth/register', async (req: TracedRequest, res: Response, next: NextFunction) => {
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
        res.setHeader('Retry-After', '60');
        sendProblem(req, res, 429, 'Too Many Requests', 'Slow down and try again later.', 'auth-rate-limited');
        return;
      }
      const result = await authUseCases.register({ name, email, password });
      if (!result.ok) {
        if (result.status === 503) res.setHeader('Retry-After', '2');
        sendProblem(req, res, result.status, result.title, result.error, result.slug, result.fieldErrors);
        return;
      }
      const oldRefresh = readCookie(req, REFRESH_COOKIE);
      if (oldRefresh) await authUseCases.logoutRefresh(oldRefresh);
      const oldBearer = extractBearer(req);
      if (oldBearer) {
        await authUseCases.logout(oldBearer);
        webSocketGateway.revokeToken(oldBearer);
      }
      res.cookie(REFRESH_COOKIE, result.refreshToken, {
        httpOnly: true, secure: process.env.NODE_ENV === 'production', sameSite: 'lax',
        path: '/api/auth', maxAge: 30 * 24 * 60 * 60 * 1000,
      });
      res.setHeader('Cache-Control', 'no-store');
      res.status(201).json({
        token: result.token,
        tokenType: result.tokenType,
        expiresIn: result.expiresIn,
        jwksUri: result.jwksUri,
        user: result.user,
        state: await workspaceUseCases.getOrCreateWorkspace(result.user.id),
      });
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/auth/login', async (req: TracedRequest, res: Response, next: NextFunction) => {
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
        res.setHeader('Retry-After', '60');
        sendProblem(req, res, 429, 'Too Many Requests', 'Slow down and try again later.', 'auth-rate-limited');
        return;
      }
      const result = await authUseCases.login({ email, password });
      if (!result.ok) {
        if (result.status === 503) res.setHeader('Retry-After', '2');
        sendProblem(req, res, result.status, result.title, result.error, result.slug, result.fieldErrors);
        return;
      }
      const oldRefresh = readCookie(req, REFRESH_COOKIE);
      if (oldRefresh) await authUseCases.logoutRefresh(oldRefresh);
      const oldBearer = extractBearer(req);
      if (oldBearer) {
        await authUseCases.logout(oldBearer);
        webSocketGateway.revokeToken(oldBearer);
      }
      res.cookie(REFRESH_COOKIE, result.refreshToken, {
        httpOnly: true, secure: process.env.NODE_ENV === 'production', sameSite: 'lax',
        path: '/api/auth', maxAge: 30 * 24 * 60 * 60 * 1000,
      });
      res.setHeader('Cache-Control', 'no-store');
      res.json({
        token: result.token,
        tokenType: result.tokenType,
        expiresIn: result.expiresIn,
        jwksUri: result.jwksUri,
        user: result.user,
        state: await workspaceUseCases.getOrCreateWorkspace(result.user.id),
      });
    } catch (err) {
      next(err);
    }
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
      if (!allowRefreshAttempt(req)) {
        res.setHeader('Retry-After', '60');
        sendProblem(req, res, 429, 'Too Many Requests', 'Slow down and try again later.', 'auth-rate-limited');
        return;
      }
      const token = extractBearer(req);
      const refreshCookie = readCookie(req, REFRESH_COOKIE);
      const [loggedOut] = await Promise.all([
        authUseCases.logout(token),
        authUseCases.logoutRefresh(refreshCookie),
      ]);
      res.clearCookie(REFRESH_COOKIE, { httpOnly: true, secure: process.env.NODE_ENV === 'production', sameSite: 'lax', path: '/api/auth' });
      if (token) webSocketGateway.revokeToken(token);
      if (loggedOut?.userId) webSocketGateway.revokeUser(loggedOut.userId, token);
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
      const result = await authUseCases.refresh(readCookie(req, REFRESH_COOKIE));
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
        jwksUri: result.jwksUri, user: result.user, state: await workspaceUseCases.getOrCreateWorkspace(result.user.id) });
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
