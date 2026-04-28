'use strict';

/**
 * Spec-literal integration coverage for Problem 2.
 *
 * The internal services use the multi-tenant signatures
 * `evaluateById(accountId, id)` / `recalculate(accountId, variableId)`.
 * The spec calls for the names and signatures `evaluateCalculation(...)`
 * and `recalculate(variableId)`. These tests exercise the spec-literal
 * adapters end-to-end against the real test database to prove they
 * reproduce the spec's worked examples.
 */

let pool;
let evaluateCalculation;
let recalculate;
let calculationService;
let variableService;

beforeAll(() => {
  process.env.PGDATABASE = process.env.PGDATABASE || 'procurifieddb_test';
  ({ pool } = require('../../src/db/pool'));
  ({ evaluateCalculation } = require('../../src/spec/evaluateCalculation'));
  ({ recalculate } = require('../../src/spec/recalculate'));
  const { createContainer } = require('../../src/container');
  const c = createContainer();
  calculationService = c.services.calculationService;
  variableService = c.services.variableService;
});

// Other integration tests (e.g. calculations.integration.test.js) update
// variable 1's value as part of asserting the realtime path. Restore the
// spec's seed value here so this file is order-independent.
beforeEach(async () => {
  await variableService.updateValue(1, 1, 2.5);
  // Recompute calculation 1 with the seed value so the very first assertion
  // in 2A sees 22.5 even if a prior test left calculated_value at 24.
  await calculationService.evaluateById(1, 1);
});

afterAll(async () => {
  await pool.end();
});

describe('Problem 2A — evaluateCalculation(calculationOrId)', () => {
  test('accepts an integer id and returns 22.5 for the spec example', async () => {
    const result = await evaluateCalculation(1);
    expect(result.calculatedValue).toBe(22.5);
  });

  test('accepts a calculation record and returns the same value', async () => {
    const ACME = 1;
    const record = await calculationService.getById(ACME, 1);
    const result = await evaluateCalculation(record);
    expect(result.calculatedValue).toBe(22.5);
  });

  test('rejects non-positive ids with TypeError', async () => {
    await expect(evaluateCalculation(0)).rejects.toThrow(TypeError);
    await expect(evaluateCalculation(-3)).rejects.toThrow(TypeError);
    await expect(evaluateCalculation('1')).rejects.toThrow(TypeError);
    await expect(evaluateCalculation(null)).rejects.toThrow(TypeError);
  });

  test('throws E_CALCULATION_NOT_FOUND for a non-existent id', async () => {
    await expect(evaluateCalculation(999_999)).rejects.toMatchObject({
      code: 'E_CALCULATION_NOT_FOUND',
    });
  });
});

describe('Problem 2B — recalculate(variableId)', () => {
  test('updates dependent calculations when the variable changes (spec example: 2.5 → 4.0)', async () => {
    const ACME = 1;

    await variableService.updateValue(ACME, 1, 4.0);

    const result = await recalculate(1);
    expect(result.failed).toBe(0);
    expect(result.recomputed).toBeGreaterThanOrEqual(1);

    const after = await calculationService.getById(ACME, 1);
    expect(after.calculatedValue).toBe(24); // 4 + 10 * 2

    await variableService.updateValue(ACME, 1, 2.5);
    await recalculate(1);
    const reset = await calculationService.getById(ACME, 1);
    expect(reset.calculatedValue).toBe(22.5);
  });

  test('rejects non-positive ids with TypeError', async () => {
    await expect(recalculate(0)).rejects.toThrow(TypeError);
    await expect(recalculate(-1)).rejects.toThrow(TypeError);
    await expect(recalculate('1')).rejects.toThrow(TypeError);
  });

  test('throws E_VARIABLE_NOT_FOUND for a variable that no tenant owns', async () => {
    await expect(recalculate(999_999)).rejects.toMatchObject({
      code: 'E_VARIABLE_NOT_FOUND',
    });
  });
});
