'use strict';

/**
 * Unit tests for the lineage service.
 *
 * The whole point of constructor injection is that this test does not
 * touch Postgres, the network, or any global module singleton. We hand
 * the service plain mocks for `resourceRepository` and `withTenantClient`
 * and assert behaviour from there.
 */

const { createLineageService } = require('../../src/services/lineageService');

function buildService(overrides = {}) {
  const fakeClient = { name: 'fake-client' };
  const resourceRepository = overrides.resourceRepository || {
    getLineage: jest.fn().mockResolvedValue({ found: true, lineage: [1, 2] }),
  };
  const withTenantClient = overrides.withTenantClient || jest.fn(async (_accountId, fn) => fn(fakeClient));
  const service = createLineageService({ resourceRepository, withTenantClient });
  return { service, resourceRepository, withTenantClient, fakeClient };
}

describe('lineageService (DI)', () => {
  test('forwards account scope and resource id to the repository', async () => {
    const { service, resourceRepository, withTenantClient, fakeClient } = buildService();

    const lineage = await service.getLineage(7, 42);

    expect(lineage).toEqual([1, 2]);
    expect(withTenantClient).toHaveBeenCalledTimes(1);
    expect(withTenantClient).toHaveBeenCalledWith(7, expect.any(Function));
    // accountId must be forwarded explicitly to the repository for the
    // belt-and-braces SQL filter on top of RLS.
    expect(resourceRepository.getLineage).toHaveBeenCalledWith(fakeClient, 7, 42);
  });

  test('throws 404 ApiError when the repository says not found', async () => {
    const { service } = buildService({
      resourceRepository: {
        getLineage: jest.fn().mockResolvedValue({ found: false, lineage: [] }),
      },
    });

    await expect(service.getLineage(1, 9999)).rejects.toMatchObject({
      status: 404,
      code: 'E_404',
    });
  });

  test('refuses to be constructed without its collaborators', () => {
    expect(() => createLineageService({})).toThrow(/resourceRepository/);
    expect(() => createLineageService({ resourceRepository: {} })).toThrow(/withTenantClient/);
  });
});
