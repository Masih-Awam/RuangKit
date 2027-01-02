import { type ProblemDetail } from '@ruangkit/contracts';

const PRESERVED_5XX_SLUGS = new Set([
  'upstream-core-error',
  'core-client-error',
  'core-offline',
]);

export function isActionable5xxProblem(problem: Pick<ProblemDetail, 'status' | 'type' | 'errorCode'>): boolean {
  const slug = problem.type?.split('/').pop();
  return Boolean(
    PRESERVED_5XX_SLUGS.has(problem.errorCode ?? '') ||
      PRESERVED_5XX_SLUGS.has(slug ?? '') ||
      problem.errorCode?.startsWith('ws-') ||
      slug?.startsWith('ws-')
  );
}

export class ApiProblemError extends Error {
  constructor(public readonly problem: ProblemDetail) {
    super(
      problem.status >= 500 && !isActionable5xxProblem(problem)
        ? 'Internal service error. Check server logs using Trace ID.'
        : problem.detail || problem.title
    );
    this.name = 'ApiProblemError';
  }
}

export async function parseProblemResponse(res: Response, fallback: string): Promise<ProblemDetail> {
  const headerTrace = res.headers.get('traceparent') ?? undefined;
  const fallbackTraceId = headerTrace ? headerTrace.split('-')[1]?.slice(0, 8) : undefined;

  try {
    const body = (await res.json()) as Partial<ProblemDetail> & { error?: string };
    const status = typeof body.status === 'number' ? body.status : res.status;
    const preserve5xx = isActionable5xxProblem({
      status,
      type: body.type || '',
      errorCode: body.errorCode,
    });
    const maskDetail = status >= 500 && !preserve5xx;
    return {
      type: body.type || 'https://ruangkit.io/problems/request-error',
      title: maskDetail ? 'Server Error' : body.title || 'Request Failed',
      status,
      detail: maskDetail
        ? 'Internal service error. Check server logs using Trace ID.'
        : body.detail || body.error || fallback,
      traceId: body.traceId || fallbackTraceId,
      ...(body.errorCode ? { errorCode: body.errorCode } : {}),
      fieldErrors: maskDetail ? undefined : body.fieldErrors,
    };
  } catch {
    return {
      type: 'https://ruangkit.io/problems/request-error',
      title: res.status >= 500 ? 'Server Error' : 'Request Failed',
      status: res.status,
      detail:
        res.status >= 500
          ? 'Internal service error. Check server logs using Trace ID.'
          : fallback,
      traceId: fallbackTraceId,
    };
  }
}
