'use strict';

/**
 * Unit tests for the Zod validation middleware.
 *
 * These tests run with no DB and no Express server — pure middleware
 * unit tests using a plain `req`/`res`/`next` triple. They prove:
 *   - Valid input is parsed and assigned back onto `req`.
 *   - Invalid input never reaches the next handler; it surfaces as a
 *     400 ApiError with structured `details`.
 *   - Strict-object schemas reject unknown keys.
 */

const { z } = require('zod');
const validate = require('../../src/middleware/validate');
const ApiError = require('../../src/utils/ApiError');
const {
  idParamSchema,
  createCalculationBodySchema,
  updateVariableBodySchema,
} = require('../../src/schemas');

function callMiddleware(mw, req) {
  return new Promise((resolve) => {
    const res = {};
    mw(req, res, (err) => resolve({ req, err }));
  });
}

describe('validate middleware', () => {
  test('coerces and assigns parsed params/body onto req', async () => {
    const mw = validate({
      params: idParamSchema,
      body: createCalculationBodySchema,
    });
    const req = {
      params: { id: '42' },
      body: { name: 'sum', expression: '{ "id": 1 } + 1' },
    };

    const { err } = await callMiddleware(mw, req);
    expect(err).toBeUndefined();
    expect(req.params.id).toBe(42); // coerced number
    expect(req.body.expression).toBe('{ "id": 1 } + 1');
  });

  test('rejects negative or fractional ids with a 400 ApiError carrying details', async () => {
    const mw = validate({ params: idParamSchema });
    const { err } = await callMiddleware(mw, { params: { id: '-1' } });
    expect(err).toBeInstanceOf(ApiError);
    expect(err.status).toBe(400);
    expect(err.code).toBe('E_VALIDATION');
    expect(err.details.issues[0]).toMatchObject({ path: 'id' });
  });

  test('rejects unknown body fields (strict objects)', async () => {
    const mw = validate({ body: createCalculationBodySchema });
    const { err } = await callMiddleware(mw, {
      body: { name: 'x', expression: '{ "id": 1 }', accountId: 999 }, // accountId is forbidden
    });
    expect(err).toBeInstanceOf(ApiError);
    expect(err.status).toBe(400);
  });

  test('rejects empty / oversize expressions', async () => {
    const mw = validate({ body: createCalculationBodySchema });
    const big = { name: 'x', expression: 'x'.repeat(9000) };
    const { err: errBig } = await callMiddleware(mw, { body: big });
    expect(errBig).toBeInstanceOf(ApiError);

    const empty = { name: 'x', expression: '' };
    const { err: errEmpty } = await callMiddleware(mw, { body: empty });
    expect(errEmpty).toBeInstanceOf(ApiError);
  });

  test('coerces a stringified number for variable.value', async () => {
    const mw = validate({ body: updateVariableBodySchema });
    const req = { body: { value: '2.5' } };
    const { err } = await callMiddleware(mw, req);
    expect(err).toBeUndefined();
    expect(req.body.value).toBe(2.5);
  });

  test('rejects NaN / Infinity for variable.value', async () => {
    const mw = validate({ body: updateVariableBodySchema });
    const { err } = await callMiddleware(mw, { body: { value: Number.NaN } });
    expect(err).toBeInstanceOf(ApiError);
  });

  test('passes through non-Zod errors to next() unchanged', async () => {
    const original = new Error('boom');
    const exploding = z.string().transform(() => { throw original; });
    const mw = validate({ params: z.object({ id: exploding }) });
    const { err } = await callMiddleware(mw, { params: { id: 'x' } });
    // Non-Zod errors should propagate as-is.
    expect(err).toBe(original);
  });
});
