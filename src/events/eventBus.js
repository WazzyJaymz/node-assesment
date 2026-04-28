'use strict';

const { EventEmitter } = require('node:events');

/**
 * Process-wide pub/sub for domain events.
 *
 * Why an EventEmitter?
 *   - The recalculation flow follows the Observer pattern: when a
 *     variable's value changes, an event is published; the
 *     recalculation service (subscriber) picks it up and re-evaluates
 *     dependent calculations asynchronously. This decouples the write
 *     path from the (potentially slow) recompute path so the API
 *     responds immediately.
 *   - For a single-instance deployment a Node EventEmitter is enough.
 *     For horizontal scale, swap the bus implementation for Redis
 *     Streams / RabbitMQ / Kafka without touching publishers or
 *     subscribers - the contract is the event name + payload shape.
 *
 * Event catalogue (single source of truth):
 */
const Events = Object.freeze({
  VariableUpdated: 'variable.updated', // { accountId, variableId, newValue, previousValue }
  CalculationUpdated: 'calculation.updated', // { accountId, calculationId, calculatedValue, expression }
  CalculationFailed: 'calculation.failed', // { accountId, calculationId, error }
});

class DomainEventBus extends EventEmitter {
  constructor() {
    super();
    // We may have many subscribers on a single channel (Socket.IO,
    // recalculator, audit log, metrics). Bump default cap.
    this.setMaxListeners(50);
  }
}

const bus = new DomainEventBus();

module.exports = { bus, Events };
