'use strict';

/**
 * Unit tests for the calculation service. Pure-Node, zero DB, zero
 * network. The point is to demonstrate that constructor injection lets
 * us exercise every branch with cheap, fast mocks.
 */

const { EventEmitter } = require('node:events');
const { createCalculationService } = require('../../src/services/calculationService');

const Events = Object.freeze({
  CalculationUpdated: 'calculation.updated',
  CalculationFailed: 'calculation.failed',
  VariableUpdated: 'variable.updated',
});

class ExpressionEvalError extends Error {
  constructor(message) {
    super(message);
    this.name = 'ExpressionEvalError';
  }
}

function buildService(overrides = {}) {
  const fakeClient = { name: 'fake-client' };

  const calculationRepository = {
    findById: jest.fn(),
    create: jest.fn(),
    updateCalculatedValue: jest.fn(),
    setDependencies: jest.fn().mockResolvedValue(undefined),
    findCalculationsForVariable: jest.fn(),
    ...overrides.calculationRepository,
  };
  const variableRepository = {
    findByIds: jest.fn().mockResolvedValue([]),
    ...overrides.variableRepository,
  };
  const withTenantClient = overrides.withTenantClient
    || jest.fn(async (_accountId, fn) => fn(fakeClient));
  const parseExpression = overrides.parseExpression
    || jest.fn().mockReturnValue({ refs: [{ id: 1 }], template: '__var_1__ + 1', placeholders: ['__var_1__'] });
  const evaluateExpression = overrides.evaluateExpression || jest.fn().mockReturnValue(42);
  const eventBus = overrides.eventBus || new EventEmitter();

  const service = createCalculationService({
    calculationRepository,
    variableRepository,
    withTenantClient,
    parseExpression,
    evaluateExpression,
    ExpressionEvalError,
    eventBus,
    events: Events,
  });

  return {
    service,
    calculationRepository,
    variableRepository,
    withTenantClient,
    parseExpression,
    evaluateExpression,
    eventBus,
    fakeClient,
  };
}

describe('calculationService (DI)', () => {
  describe('getById', () => {
    test('returns the calculation from the repository scoped by account', async () => {
      const expected = { id: 9, name: 'x', expression: '{ "id": 1 }', calculatedValue: 1, accountId: 1 };
      const { service, calculationRepository, withTenantClient, fakeClient } = buildService({
        calculationRepository: {
          findById: jest.fn().mockResolvedValue(expected),
        },
      });

      const result = await service.getById(1, 9);

      expect(result).toBe(expected);
      expect(withTenantClient).toHaveBeenCalledWith(1, expect.any(Function));
      expect(calculationRepository.findById).toHaveBeenCalledWith(fakeClient, 1, 9);
    });

    test('throws 404 when the calculation is not visible', async () => {
      const { service } = buildService({
        calculationRepository: { findById: jest.fn().mockResolvedValue(null) },
      });
      await expect(service.getById(1, 9)).rejects.toMatchObject({ status: 404 });
    });
  });

  describe('createCalculation', () => {
    test('parses, resolves variables, persists, and emits an event', async () => {
      const created = { id: 10, name: 'sum', expression: '{ "id": 1 } + 1', accountId: 1, calculatedValue: null };
      const updated = { ...created, calculatedValue: 42 };
      const { service, calculationRepository, variableRepository, parseExpression, evaluateExpression, eventBus } = buildService({
        calculationRepository: {
          create: jest.fn().mockResolvedValue(created),
          updateCalculatedValue: jest.fn().mockResolvedValue(updated),
        },
        variableRepository: {
          findByIds: jest.fn().mockResolvedValue([{ id: 1, value: 41 }]),
        },
      });

      const seen = new Promise((resolve) => eventBus.once(Events.CalculationUpdated, resolve));
      const result = await service.createCalculation(1, { name: 'sum', expression: '{ "id": 1 } + 1' });

      expect(result).toBe(updated);
      expect(parseExpression).toHaveBeenCalledWith('{ "id": 1 } + 1');
      expect(variableRepository.findByIds).toHaveBeenCalledWith(expect.anything(), 1, [1]);
      expect(evaluateExpression).toHaveBeenCalledWith('{ "id": 1 } + 1', { 1: 41 });
      expect(calculationRepository.setDependencies).toHaveBeenCalledWith(expect.anything(), 1, 10, [1]);
      expect(calculationRepository.updateCalculatedValue).toHaveBeenCalledWith(expect.anything(), 1, 10, 42);

      const event = await seen;
      expect(event).toMatchObject({ accountId: 1, calculationId: 10, calculatedValue: 42 });
    });

    test('rejects expressions with unknown variable references with 422', async () => {
      const { service } = buildService({
        parseExpression: jest.fn().mockReturnValue({ refs: [{ id: 7 }], template: '__var_7__', placeholders: ['__var_7__'] }),
        variableRepository: { findByIds: jest.fn().mockResolvedValue([]) },
        calculationRepository: { create: jest.fn().mockResolvedValue({ id: 1, accountId: 1, expression: '{ "id": 7 }' }) },
      });

      await expect(
        service.createCalculation(1, { name: 'x', expression: '{ "id": 7 }' })
      ).rejects.toMatchObject({ status: 422, code: 'E_UNKNOWN_VARIABLE' });
    });

    test('rejects malformed expressions with 400 (parser failure surfaces before any DB call)', async () => {
      const { service, calculationRepository } = buildService({
        parseExpression: jest.fn(() => { throw new Error('Unbalanced braces'); }),
      });
      await expect(
        service.createCalculation(1, { name: 'x', expression: 'oops' })
      ).rejects.toMatchObject({ status: 400, code: 'E_EXPRESSION_PARSE' });
      // Parser failure must short-circuit before we touch the DB.
      expect(calculationRepository.create).not.toHaveBeenCalled();
    });

    test('translates evaluator errors into 422 ApiErrors', async () => {
      const { service } = buildService({
        evaluateExpression: jest.fn(() => { throw new ExpressionEvalError('Division by zero'); }),
        variableRepository: {
          findByIds: jest.fn().mockResolvedValue([{ id: 1, value: 1 }]),
        },
        calculationRepository: { create: jest.fn().mockResolvedValue({ id: 1, accountId: 1, expression: 'x' }) },
      });
      await expect(
        service.createCalculation(1, { name: 'x', expression: '{ "id": 1 } / 0' })
      ).rejects.toMatchObject({ status: 422, code: 'E_EXPRESSION_EVAL' });
    });
  });
});
