'use strict';

const { bus, Events } = require('../../src/events/eventBus');

describe('eventBus', () => {
  test('exports event constants and a working emitter', (done) => {
    expect(Events.VariableUpdated).toBe('variable.updated');
    expect(Events.CalculationUpdated).toBe('calculation.updated');

    const handler = (payload) => {
      expect(payload.accountId).toBe(1);
      bus.off(Events.VariableUpdated, handler);
      done();
    };

    bus.on(Events.VariableUpdated, handler);
    bus.emit(Events.VariableUpdated, { accountId: 1, variableId: 9 });
  });
});
