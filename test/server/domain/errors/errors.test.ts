import { describe, it, expect } from 'vitest';
import {
  AppError,
  validationError,
  conflictError,
  badGatewayError,
} from '../../../../server/domain/errors.ts';

describe('server/domain/errors', () => {
  it('constructs AppError and all domain error helper variants', () => {
    const base = new AppError(418, 'Teapot', 'short');
    expect(base.name).toBe('AppError');
    expect(base.status).toBe(418);
    expect(base.title).toBe('Teapot');
    expect(base.detail).toBe('short');
    expect(base.slug).toBe('request-error');
    expect(base.fieldErrors).toBeUndefined();

    const val = validationError('bad input', { name: 'min 2' });
    expect(val.status).toBe(422);
    expect(val.slug).toBe('validation-error');
    expect(val.fieldErrors).toEqual({ name: 'min 2' });

    const conf = conflictError('duplicate email');
    expect(conf.status).toBe(409);
    expect(conf.slug).toBe('conflict');
    expect(conf.detail).toBe('duplicate email');

    const gw = badGatewayError('upstream offline');
    expect(gw.status).toBe(502);
    expect(gw.slug).toBe('upstream-core-error');
  });
});
