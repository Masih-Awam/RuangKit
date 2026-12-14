export class AppError extends Error {
  constructor(
    public readonly status: number,
    public readonly title: string,
    public readonly detail: string,
    public readonly slug: string = 'request-error',
    public readonly fieldErrors?: Record<string, string>
  ) {
    super(detail);
    this.name = 'AppError';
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

export function badGatewayError(internalDetail: string): AppError {
  return new AppError(502, 'Bad Gateway', internalDetail, 'upstream-core-error');
}
