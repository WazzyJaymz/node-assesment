'use strict';

const { EventEmitter } = require('node:events');
const { createVariableService } = require('../../src/services/variableService');

const Events = Object.freeze({ VariableUpdated: 'variable.updated' });

function buildService(overrides = {}) {
  const fakeClient = { name: 'fake-client' };
  const variableRepository = {
    findById: jest.fn(),
    updateValue: jest.fn(),
    ...overrides.variableRepository,
  };
  const withTenantClient = overrides.withTenantClient
    || jest.fn(async (_accountId, fn) => fn(fakeClient));
  const eventBus = overrides.eventBus || new EventEmitter();
  const service = createVariableService({
    variableRepository,
    withTenantClient,
    eventBus,
    events: Events,
  });
  return { service, variableRepository, withTenantClient, eventBus, fakeClient };
}

describe('variableService (DI)', () => {
  test('updates the value, returns it, and emits variable.updated', async () => {
    const before = { id: 1, name: 'baseRate', value: 2, accountId: 1 };
    const after = { id: 1, name: 'baseRate', value: 5, accountId: 1 };
    const { service, variableRepository, eventBus } = buildService({
      variableRepository: {
        findById: jest.fn().mockResolvedValue(before),
        updateValue: jest.fn().mockResolvedValue(after),
      },
    });

    const seen = new Promise((resolve) => eventBus.once(Events.VariableUpdated, resolve));
    const result = await service.updateValue(1, 1, 5);

    expect(result).toBe(after);
    // accountId is forwarded as the second positional arg to every repo call.
    expect(variableRepository.findById).toHaveBeenCalledWith(expect.anything(), 1, 1);
    expect(variableRepository.updateValue).toHaveBeenCalledWith(expect.anything(), 1, 1, 5);

    const event = await seen;
    expect(event).toEqual({ accountId: 1, variableId: 1, previousValue: 2, newValue: 5 });
  });

  test('rejects non-finite values with 400', async () => {
    const { service } = buildService();
    await expect(service.updateValue(1, 1, Number.NaN)).rejects.toMatchObject({ status: 400 });
    await expect(service.updateValue(1, 1, Infinity)).rejects.toMatchObject({ status: 400 });
    await expect(service.updateValue(1, 1, 'oops')).rejects.toMatchObject({ status: 400 });
  });

  test('throws 404 when the variable is not visible', async () => {
    const { service } = buildService({
      variableRepository: { findById: jest.fn().mockResolvedValue(null) },
    });
    await expect(service.updateValue(1, 999, 1)).rejects.toMatchObject({ status: 404 });
  });
});
