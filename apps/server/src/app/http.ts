import type { Request, Response } from 'express';
import { createProblem } from '@ruangkit/contracts';

export interface TracedRequest extends Request {
  traceparent?: string;
}

export const REFRESH_COOKIE = 'ruangkit_refresh';

export function extractBearer(req: Request): string | undefined {
  const header = req.headers.authorization;
  if (!header || !header.startsWith('Bearer ')) return undefined;
  return header.slice(7).trim();
}

export function readCookie(req: Request, name: string): string | undefined {
  const raw = req.headers.cookie;
  if (!raw) return undefined;
  for (const part of raw.split(';')) {
    const separator = part.indexOf('=');
    if (separator < 0 || part.slice(0, separator).trim() !== name) continue;
    try { return decodeURIComponent(part.slice(separator + 1).trim()); } catch { return undefined; }
  }
  return undefined;
}

export function isSameOriginRequest(req: Request, publicBaseUrl?: string): boolean {
  const origin = req.headers.origin;
  if (!origin) return true;
  try {
    const requestOrigin = publicBaseUrl
      ? new URL(publicBaseUrl).origin
      : `${req.protocol}://${req.get('host')}`;
    return new URL(origin).origin === requestOrigin;
  } catch {
    return false;
  }
}

export function sendProblem(
  req: TracedRequest,
  res: Response,
  status: number,
  title: string,
  detail: string,
  slug: string,
  fieldErrors?: Record<string, string>,
  metadata?: { errorCode?: string; stage?: string; retryable?: boolean }
): void {
  const problem = createProblem(
    status,
    title,
    detail,
    slug,
    req.originalUrl,
    req.traceparent,
    fieldErrors
  );
  res
    .status(status)
    .type('application/problem+json')
    .json({
      ...problem,
      ...(metadata?.errorCode ? { errorCode: metadata.errorCode } : {}),
      ...(metadata?.stage ? { stage: metadata.stage } : {}),
      ...(typeof metadata?.retryable === 'boolean' ? { retryable: metadata.retryable } : {}),
    });
}
