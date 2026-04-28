'use strict';

/**
 * Variable service.
 *
 * Use cases:
 *   - `getById(accountId, id)`: tenant-scoped read; 404 if hidden.
 *   - `updateValue(accountId, id, newValue)`: writes the new value and
 *     publishes a `variable.updated` domain event so the recalculation
 *     observer can pick it up asynchronously. The HTTP request returns
 *     immediately; recalculation runs out of band.
 *
 * `accountId` is forwarded to every repository call so account scoping
 * is enforced both at the SQL filter and via Postgres RLS.
 */

const ApiError = require('../utils/ApiError');

function createVariableService({ variableRepository, withTenantClient, eventBus, events }) {
  if (!variableRepository) throw new TypeError('createVariableService: variableRepository is required');
  if (typeof withTenantClient !== 'function') {
    throw new TypeError('createVariableService: withTenantClient must be a function');
  }
  if (!eventBus || typeof eventBus.emit !== 'function') {
    throw new TypeError('createVariableService: eventBus must expose emit()');
  }
  if (!events || !events.VariableUpdated) {
    throw new TypeError('createVariableService: events.VariableUpdated is required');
  }

  async function updateValue(accountId, variableId, newValue) {
    if (typeof newValue !== 'number' || !Number.isFinite(newValue)) {
      throw ApiError.badRequest('value must be a finite number');
    }

    const { previous, current } = await withTenantClient(accountId, async (client) => {
      const before = await variableRepository.findById(client, accountId, variableId);
      if (!before) throw ApiError.notFound(`Variable ${variableId} not found`);
      const after = await variableRepository.updateValue(client, accountId, variableId, newValue);
      if (!after) throw ApiError.notFound(`Variable ${variableId} not found`);
      return { previous: before.value, current: after };
    });

    eventBus.emit(events.VariableUpdated, {
      accountId,
      variableId,
      previousValue: previous,
      newValue: current.value,
    });

    return current;
  }

  async function getById(accountId, id) {
    return withTenantClient(accountId, async (client) => {
      const variable = await variableRepository.findById(client, accountId, id);
      if (!variable) throw ApiError.notFound(`Variable ${id} not found`);
      return variable;
    });
  }

  return { getById, updateValue };
}

module.exports = { createVariableService };
