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
  webSocketGateway: Pick<WebSocketGateway, 'revokeToken'>;
  publicBaseUrl: string;
}

export function registerAuthRoutes(app: Express, deps: AuthRouteDeps): void {
  const { auth: authUseCases, workspace: workspaceUseCases, webSocketGateway, publicBaseUrl } = deps;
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

  app.get('/.well-known/jwks.json', (_req, res) => {
    res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
    res.type('application/json').json(authUseCases.getJwks());
  });

  app.get('/api/auth/jwks.json', (_req, res) => {
    res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
    res.type('application/json').json(authUseCases.getJwks());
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
      state: await workspaceUseCases.getOrCreateWorkspace(result.user.id),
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
      state: await workspaceUseCases.getOrCreateWorkspace(result.user.id),
    });
  });

  app.post('/api/auth/logout', (req, res) => {
    if (!isSameOriginRequest(req, publicBaseUrl)) {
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

  app.post('/api/auth/refresh', async (req: TracedRequest, res: Response) => {
    if (!isSameOriginRequest(req, publicBaseUrl)) {
      sendProblem(req, res, 403, 'Forbidden', 'Cross-origin authentication request rejected.', 'csrf-rejected');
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
