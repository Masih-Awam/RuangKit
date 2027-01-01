export class AppError extends Error {
  public readonly status: number;
  public readonly title: string;
  public readonly detail: string;
  public readonly slug: string;
  public readonly fieldErrors?: Record<string, string>;
  public readonly errorCode?: string;
  public readonly stage?: string;
  public readonly retryable?: boolean;

  constructor(
    status: number,
    title: string,
    detail: string,
    slug: string = 'request-error',
    fieldErrors?: Record<string, string>,
    metadata?: { errorCode?: string; stage?: string; retryable?: boolean; cause?: unknown }
  ) {
    super(detail, metadata?.cause !== undefined ? { cause: metadata.cause } : undefined);
    this.name = 'AppError';
    this.status = status;
    this.title = title;
    this.detail = detail;
    this.slug = slug;
    this.fieldErrors = fieldErrors;
    this.errorCode = metadata?.errorCode;
    this.stage = metadata?.stage;
    this.retryable = metadata?.retryable;
  }
}

export function validationError(
  detail: string,
  fieldErrors?: Record<string, string>
): AppError {
  return new AppError(422, 'Unprocessable Content', detail, 'validation-error', fieldErrors);
}

export function conflictError(detail: string): AppError {
  return new AppError(409, 'Conflict', detail, 'conflict');
}

export function badGatewayError(internalDetail: string, cause?: unknown): AppError {
  return new AppError(502, 'Bad Gateway', internalDetail, 'upstream-core-error', undefined, cause !== undefined ? { cause } : undefined);
}
