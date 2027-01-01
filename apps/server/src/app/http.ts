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

export function isSameOriginRequest(
  req: Request,
  publicBaseUrl?: string,
  allowedOrigins: string[] = []
): boolean {
  const secFetchSite = req.headers['sec-fetch-site'];
  if (typeof secFetchSite === 'string' && secFetchSite.toLowerCase() === 'cross-site') {
    return false;
  }
  const candidate = req.headers.origin || req.headers.referer;
  if (!candidate) {
    // Allow non-browser / native / CLI clients that do not send Origin, Referer, or cross-site Sec-Fetch-Site.
    return true;
  }
  try {
    const candidateOrigin = new URL(candidate).origin;
    if (publicBaseUrl && candidateOrigin === new URL(publicBaseUrl).origin) {
      return true;
    }
    if (allowedOrigins.includes(candidateOrigin)) {
      return true;
    }
    if (process.env.NODE_ENV !== 'production') {
      const host = req.get('host') || '';
      if (/^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i.test(host)) {
        return candidateOrigin === `${req.protocol}://${host}`;
      }
    }
    return false;
  } catch {
    return false;
  }
}

const UNSAFE_OBJECT_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

export function hasUnsafeJsonShape(value: unknown, maxDepth = 24): boolean {
  const stack: Array<{ node: unknown; depth: number }> = [{ node: value, depth: 0 }];
  while (stack.length > 0) {
    const { node, depth } = stack.pop()!;
    if (depth > maxDepth) return true;
    if (!node || typeof node !== 'object') continue;
    if (Array.isArray(node)) {
      for (const item of node) stack.push({ node: item, depth: depth + 1 });
      continue;
    }
    for (const key of Object.keys(node)) {
      if (UNSAFE_OBJECT_KEYS.has(key)) return true;
      stack.push({ node: (node as Record<string, unknown>)[key], depth: depth + 1 });
    }
  }
  return false;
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
    req.originalUrl ? req.originalUrl.split('?')[0] : undefined,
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
