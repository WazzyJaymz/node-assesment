'use strict';

/**
 * Calculation service.
 *
 * Owns the "expression -> persisted calculated value" use case.
 * Pure orchestration: never speaks SQL directly, never knows what
 * transport delivered the request.
 *
 * Account scoping is enforced two ways:
 *   1. Every repository call receives `accountId` and the repo SQL
 *      includes explicit `account_id = $X` filters.
 *   2. Postgres RLS policies match `account_id = app_current_account_id()`
 *      against the GUC set by `withTenantClient`.
 *
 * Either alone would isolate tenants; running both means a bug in one
 * cannot leak data through the other.
 */

const ApiError = require('../utils/ApiError');

function createCalculationService({
  calculationRepository,
  variableRepository,
  withTenantClient,
  parseExpression,
  evaluateExpression,
  ExpressionEvalError,
  eventBus,
  events,
}) {
  if (!calculationRepository) throw new TypeError('createCalculationService: calculationRepository is required');
  if (!variableRepository) throw new TypeError('createCalculationService: variableRepository is required');
  if (typeof withTenantClient !== 'function') {
    throw new TypeError('createCalculationService: withTenantClient must be a function');
  }
  if (typeof parseExpression !== 'function') {
    throw new TypeError('createCalculationService: parseExpression must be a function');
  }
  if (typeof evaluateExpression !== 'function') {
    throw new TypeError('createCalculationService: evaluateExpression must be a function');
  }
  if (!ExpressionEvalError) throw new TypeError('createCalculationService: ExpressionEvalError is required');
  if (!eventBus || typeof eventBus.emit !== 'function') {
    throw new TypeError('createCalculationService: eventBus must expose emit()');
  }
  if (!events || !events.CalculationUpdated) {
    throw new TypeError('createCalculationService: events.CalculationUpdated is required');
  }

  async function resolveVariableScope(client, accountId, refs) {
    if (refs.length === 0) return {};
    const ids = refs.map((r) => r.id);
    const variables = await variableRepository.findByIds(client, accountId, ids);
    const found = new Set(variables.map((v) => v.id));
    const missing = ids.filter((id) => !found.has(id));
    if (missing.length > 0) {
      throw ApiError.unprocessable(
        `Calculation references unknown variable id(s): ${missing.join(', ')}`,
        { code: 'E_UNKNOWN_VARIABLE', details: { missing } }
      );
    }
    return Object.fromEntries(variables.map((v) => [v.id, v.value]));
  }

  function safeEvaluate(expression, scope) {
    try {
      return evaluateExpression(expression, scope);
    } catch (err) {
      if (err instanceof ExpressionEvalError) {
        throw ApiError.unprocessable(err.message, { code: 'E_EXPRESSION_EVAL' });
      }
      throw err;
    }
  }

  function emitUpdated(accountId, calculation) {
    eventBus.emit(events.CalculationUpdated, {
      accountId,
      calculationId: calculation.id,
      calculatedValue: calculation.calculatedValue,
      expression: calculation.expression,
    });
  }

  async function evaluateById(accountId, calculationId) {
    return withTenantClient(accountId, async (client) => {
      const calculation = await calculationRepository.findById(client, accountId, calculationId);
      if (!calculation) throw ApiError.notFound(`Calculation ${calculationId} not found`);

      const { refs } = parseExpression(calculation.expression);
      const scope = await resolveVariableScope(client, accountId, refs);
      const value = safeEvaluate(calculation.expression, scope);

      await calculationRepository.setDependencies(
        client,
        accountId,
        calculation.id,
        refs.map((r) => r.id)
      );

      const updated = await calculationRepository.updateCalculatedValue(
        client, accountId, calculation.id, value
      );
      emitUpdated(accountId, updated);
      return updated;
    });
  }

  async function createCalculation(accountId, { name, expression }) {
    let parsed;
    try {
      parsed = parseExpression(expression);
    } catch (err) {
      throw ApiError.badRequest(err.message, { code: 'E_EXPRESSION_PARSE' });
    }

    return withTenantClient(accountId, async (client) => {
      const created = await calculationRepository.create(client, { name, expression, accountId });
      const scope = await resolveVariableScope(client, accountId, parsed.refs);
      const value = safeEvaluate(expression, scope);
      await calculationRepository.setDependencies(
        client, accountId, created.id, parsed.refs.map((r) => r.id)
      );
      const updated = await calculationRepository.updateCalculatedValue(
        client, accountId, created.id, value
      );
      emitUpdated(accountId, updated);
      return updated;
    });
  }

  async function getById(accountId, id) {
    return withTenantClient(accountId, async (client) => {
      const calculation = await calculationRepository.findById(client, accountId, id);
      if (!calculation) throw ApiError.notFound(`Calculation ${id} not found`);
      return calculation;
    });
  }

  return { evaluateById, createCalculation, getById };
}

module.exports = { createCalculationService };
