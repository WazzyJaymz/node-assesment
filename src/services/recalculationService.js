'use strict';

/**
 * Recalculation engine (Task 2B - Observer / Event-Driven).
 *
 * Why an observer instead of a synchronous loop in the variable update
 * handler:
 *   - The update endpoint returns immediately. The downstream work
 *     (find dependents, re-evaluate, persist, broadcast) can be
 *     arbitrarily heavy and is decoupled from the API request lifecycle.
 *   - Per-calculation success/failure is itself an event, so Socket.IO,
 *     audit logs, metrics or OpenTelemetry can subscribe without any
 *     change here.
 *   - Replacing the EventEmitter with Redis Pub/Sub or BullMQ is a
 *     one-file swap because publishers and subscribers do not depend on
 *     the transport.
 *
 * This module is a factory; the production graph is wired in
 * `src/container.js`. Tests instantiate it with mocks.
 */

const pLimit = require('p-limit');

function createRecalculationService({
  calculationRepository,
  variableRepository,
  withTenantClient,
  parseExpression,
  evaluateExpression,
  ExpressionEvalError,
  eventBus,
  events,
  concurrency = 8,
  logger,
}) {
  if (!calculationRepository) throw new TypeError('createRecalculationService: calculationRepository is required');
  if (!variableRepository) throw new TypeError('createRecalculationService: variableRepository is required');
  if (typeof withTenantClient !== 'function') {
    throw new TypeError('createRecalculationService: withTenantClient must be a function');
  }
  if (typeof parseExpression !== 'function') {
    throw new TypeError('createRecalculationService: parseExpression must be a function');
  }
  if (typeof evaluateExpression !== 'function') {
    throw new TypeError('createRecalculationService: evaluateExpression must be a function');
  }
  if (!ExpressionEvalError) throw new TypeError('createRecalculationService: ExpressionEvalError is required');
  if (!eventBus || typeof eventBus.emit !== 'function' || typeof eventBus.on !== 'function') {
    throw new TypeError('createRecalculationService: eventBus must expose on() and emit()');
  }
  if (!events || !events.VariableUpdated) {
    throw new TypeError('createRecalculationService: events.VariableUpdated is required');
  }

  const log = logger || { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} };
  let started = false;
  let listener;

  async function recomputeOne(accountId, calc) {
    return withTenantClient(accountId, async (client) => {
      const { refs } = parseExpression(calc.expression);
      const ids = refs.map((r) => r.id);
      const vars = await variableRepository.findByIds(client, accountId, ids);
      const scope = Object.fromEntries(vars.map((v) => [v.id, v.value]));
      const value = evaluateExpression(calc.expression, scope);
      return calculationRepository.updateCalculatedValue(client, accountId, calc.id, value);
    });
  }

  async function recalculate(accountId, variableId) {
    return withTenantClient(accountId, async (client) => {
      const dependents = await calculationRepository.findCalculationsForVariable(
        client, accountId, variableId
      );
      if (dependents.length === 0) {
        log.debug({ accountId, variableId }, 'No dependent calculations to recompute');
        return { recomputed: 0, failed: 0, total: 0 };
      }

      const limit = pLimit(concurrency);
      const results = await Promise.allSettled(
        dependents.map((calc) => limit(() => recomputeOne(accountId, calc)))
      );

      let succeeded = 0;
      let failed = 0;
      for (let i = 0; i < results.length; i++) {
        const calc = dependents[i];
        const result = results[i];
        if (result.status === 'fulfilled') {
          succeeded++;
          eventBus.emit(events.CalculationUpdated, {
            accountId,
            calculationId: result.value.id,
            calculatedValue: result.value.calculatedValue,
            expression: result.value.expression,
          });
        } else {
          failed++;
          const err = result.reason;
          const message = err instanceof ExpressionEvalError
            ? `Eval error: ${err.message}`
            : err && err.message ? err.message : 'Unknown recalculation error';
          log.warn(
            { err, accountId, calculationId: calc.id, variableId },
            'Calculation recompute failed'
          );
          eventBus.emit(events.CalculationFailed, {
            accountId,
            calculationId: calc.id,
            error: message,
          });
        }
      }

      log.info(
        { accountId, variableId, total: dependents.length, succeeded, failed },
        'Recalculation complete'
      );

      return { recomputed: succeeded, failed, total: dependents.length };
    });
  }

  function start() {
    if (started) return;
    started = true;
    listener = async ({ accountId, variableId }) => {
      try {
        await recalculate(accountId, variableId);
      } catch (err) {
        log.error({ err, accountId, variableId }, 'Recalculation handler crashed');
      }
    };
    eventBus.on(events.VariableUpdated, listener);
    log.info('Recalculation observer subscribed to variable.updated');
  }

  function stop() {
    if (!started) return;
    if (listener) eventBus.off(events.VariableUpdated, listener);
    listener = null;
    started = false;
  }

  return { start, stop, recalculate };
}

module.exports = { createRecalculationService };
