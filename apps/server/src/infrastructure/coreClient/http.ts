import crypto from 'node:crypto';
import { fetch as undiciFetch, type RequestInit as UndiciRequestInit } from 'undici';
import { extractFullTraceId, extractSpanId, isValidTraceparent, nowIso, type ProblemDetail } from '@ruangkit/contracts';
import type { MqttConnectionState, TuyaConnectionState } from '@ruangkit/contracts';
import { AppError, badGatewayError } from '../../domain/errors.ts';
import { createPinnedPublicDispatcher } from '../envConfig.ts';
import { getTraceContext, recordContextSpan } from '../observability/ObservabilityContext.ts';
import { extractErrorDetails, sanitizeClientErrorDetail, sanitizeDiagnosticText, toRouteTemplate } from '../observability/redaction.ts';

export const DEFAULT_MQTT_STATUS: MqttConnectionState = {
  status: 'needs_credentials',
  brokerUrl: '',
  protocolVersion: 5,
  messageCount: 0,
  topicsSeen: [],
};

export const DEFAULT_TUYA_STATUS: TuyaConnectionState = {
  cloudStatus: 'needs_credentials',
  region: 'sg',
  pulsarStatus: 'disconnected',
  clientIdSet: false,
  localDevicesOnline: 0,
  discoveredLan: [],
};

export class CoreHttpTransportError extends AppError {
  public readonly isTransportOutage = true;

  constructor(detail: string, cause?: unknown) {
    super(502, 'Upstream Core Error', detail, 'upstream-core-error', undefined, cause !== undefined ? { cause } : undefined);
    this.name = 'CoreHttpTransportError';
  }
}

function formatTransportErrorMessage(err: unknown): string {
  const details = extractErrorDetails(err);
  if (details.causeChain.length === 0) return sanitizeClientErrorDetail(details.message, 300);
  const causes = details.causeChain.map((c) => `${c.type}: ${c.message}`).join(' -> ');
  return sanitizeClientErrorDetail(`${details.message} (${causes})`, 300);
}

export function summarizeUpstreamError(
  res: Pick<Response, 'status' | 'headers'>,
  text: string,
  parsed: unknown
): { detail: string; isHtmlProxyError: boolean } {
  const contentType = (res.headers.get('content-type') || '').toLowerCase();
  const trimmed = text.trim();
  const isHtml =
    contentType.includes('text/html') ||
    /^<(?:!doctype|html|head|body)\b/i.test(trimmed) ||
    (trimmed.startsWith('<') && trimmed.includes('</'));

  if (isHtml) {
    const detail = `Upstream proxy returned HTTP ${res.status} HTML error page. Direct Core HTTP origin is unreachable.`;
    return { detail, isHtmlProxyError: true };
  }

  const problem = (parsed && typeof parsed === 'object' ? parsed : {}) as Partial<ProblemDetail>;
  const rawDetail = sanitizeClientErrorDetail(
    String(problem.detail || problem.title || `Core HTTP ${res.status}`)
      .replace(/\s+/g, ' ')
      .trim(),
    300
  );

  return {
    detail: rawDetail || `Core HTTP ${res.status}`,
    isHtmlProxyError: false,
  };
}


export async function performCoreHttpRequest<T>(opts: {
  baseUrl: string;
  token: string;
  name: string;
  allowLoopbackForTest: boolean;
  method: string;
  path: string;
  traceparent: string;
  body?: unknown;
  timeoutMs: number;
}): Promise<{ data: T; latencyMs: number; status: number }> {
  const { baseUrl, token, name, allowLoopbackForTest, method, path, traceparent, body, timeoutMs } = opts;
    if (!baseUrl || !token) {
      throw new AppError(
        400,
        'Core HTTP Unavailable',
        `Core "${name}" is linked via Cloud MQTT.`,
        'core-unconfigured',
        { coreId: 'Direct HTTP URL required for DB/Console tools.' }
      );
    }

    const startedAt = nowIso();
    const started = Date.now();
    const ctx = getTraceContext();
    const traceId = extractFullTraceId(traceparent) || ctx?.traceId || '';
    const clientSpanId = crypto.randomBytes(8).toString('hex');
    const parentSpanId = ctx?.spanId ?? (isValidTraceparent(traceparent) ? extractSpanId(traceparent) : undefined);
    const clientTraceparent = traceId ? `00-${traceId}-${clientSpanId}-01` : traceparent;
    const routeTemplate = toRouteTemplate(path, 200);
    const emitCoreSpan = (status: 'ok' | 'error', statusCode?: number, errorType?: string, errorMessage?: string) => {
      if (!traceId || !ctx?.workspaceId) return;
      recordContextSpan({
        spanId: clientSpanId,
        ...(parentSpanId ? { parentSpanId } : {}),
        traceId,
        traceparent: clientTraceparent,
        workspaceId: ctx.workspaceId,
        actorUserId: ctx.actorUserId,
        scope: ctx.scope,
        kind: 'core_http',
        name: `core ${method} ${routeTemplate}`,
        status,
        ...(statusCode !== undefined ? { statusCode } : {}),
        startedAt,
        endedAt: nowIso(),
        durationMs: Math.max(0, Date.now() - started),
        ...(errorType ? { errorType: sanitizeDiagnosticText(errorType, 120) } : {}),
        ...(errorMessage ? { errorMessage: sanitizeDiagnosticText(errorMessage, 300) } : {}),
        attributes: { coreName: sanitizeDiagnosticText(name, 80), method, routeTemplate },
        isRemoteObserved: true,
      });
    };
    let res: Pick<Response, 'ok' | 'status' | 'headers' | 'text'>;
    let dispatcher: Awaited<ReturnType<typeof createPinnedPublicDispatcher>> | undefined;
    try {
      dispatcher = allowLoopbackForTest
        ? undefined
        : await createPinnedPublicDispatcher(new URL(baseUrl).hostname);
      const headers = {
        Authorization: `Bearer ${token}`,
        traceparent: clientTraceparent,
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      };
      const serializedBody = body !== undefined ? JSON.stringify(body) : undefined;
      if (dispatcher) {
        // Use undici's own fetch with the undici Agent dispatcher to avoid Node's
        // bundled undici v6 mismatch (UND_ERR_INVALID_ARG: invalid onRequestStart method).
        const undiciInit: UndiciRequestInit = {
          method,
          headers,
          body: serializedBody,
          signal: AbortSignal.timeout(timeoutMs),
          redirect: 'error',
          dispatcher,
        };
        res = await undiciFetch(`${baseUrl}${path}`, undiciInit);
      } else {
        res = await fetch(`${baseUrl}${path}`, {
          method,
          headers,
          body: serializedBody,
          signal: AbortSignal.timeout(timeoutMs),
          redirect: 'error',
        });
      }
    } catch (err) {
      await dispatcher?.close().catch(() => {});
      const summaryMsg = formatTransportErrorMessage(err);
      emitCoreSpan('error', undefined, 'CoreHttpTransportError', summaryMsg);
      throw new CoreHttpTransportError(`Core "${name}" unreachable on ${path}: ${summaryMsg}`, err);
    }
    const latencyMs = Date.now() - started;

    let text: string;
    try {
      text = await res.text();
    } catch (err) {
      const summaryMsg = formatTransportErrorMessage(err);
      emitCoreSpan('error', res.status, 'CoreHttpBodyError', summaryMsg);
      throw new CoreHttpTransportError(`Core "${name}" response body error on ${path}: ${summaryMsg}`, err);
    } finally {
      await dispatcher?.close().catch(() => {});
    }
    let parsed: unknown = {};
    if (text) {
      try {
        parsed = JSON.parse(text);
      } catch {
        parsed = {};
      }
    }

    if (!res.ok) {
      const problem = (parsed && typeof parsed === 'object' ? parsed : {}) as Partial<ProblemDetail> & {
        errorCode?: string;
        stage?: string;
        retryable?: boolean;
      };
      const { detail, isHtmlProxyError } = summarizeUpstreamError(res, text, parsed);
      emitCoreSpan('error', res.status, 'CoreHttpError', detail);
      if (isHtmlProxyError && res.status >= 502 && res.status <= 504) {
        throw new CoreHttpTransportError(
          `Core "${name}" HTTP ${res.status} on ${path}: ${detail}`
        );
      }
      if (res.status >= 500) {
        throw badGatewayError(`Core "${name}" HTTP ${res.status} on ${path}: ${detail}`);
      }
      const rawCode = typeof problem.errorCode === 'string' ? problem.errorCode : undefined;
      const rawStage = typeof problem.stage === 'string' ? problem.stage : undefined;
      throw new AppError(
        res.status,
        problem.title || 'Core Request Error',
        detail,
        rawCode ? `core-${rawCode.toLowerCase().replace(/[^a-z0-9]+/g, '-')}` : 'core-client-error',
        problem.fieldErrors,
        {
          ...(rawCode ? { errorCode: rawCode } : {}),
          ...(rawStage ? { stage: rawStage } : {}),
          ...(typeof problem.retryable === 'boolean' ? { retryable: problem.retryable } : {}),
        }
      );
    }

    emitCoreSpan('ok', res.status);
    return { data: parsed as T, latencyMs, status: res.status };
  
}
