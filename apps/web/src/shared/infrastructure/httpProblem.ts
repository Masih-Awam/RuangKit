import { type ProblemDetail } from '@ruangkit/contracts';

export class ApiProblemError extends Error {
  constructor(public readonly problem: ProblemDetail) {
    super(
      problem.status >= 500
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
    return {
      type: body.type || 'https://ruangkit.io/problems/request-error',
      title: status >= 500 ? 'Server Error' : body.title || 'Request Failed',
      status,
      detail:
        status >= 500
          ? 'Internal service error. Check server logs using Trace ID.'
          : body.detail || body.error || fallback,
      traceId: body.traceId || fallbackTraceId,
      fieldErrors: status >= 500 ? undefined : body.fieldErrors,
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
