'use strict';

/**
 * Lineage service.
 *
 * Pure orchestration: given an authenticated `accountId` and a resource
 * id, returns the chain of ancestors. The service forwards `accountId`
 * to the repository, which adds explicit `account_id` filters on top of
 * the database-level RLS policies.
 */

const ApiError = require('../utils/ApiError');

function createLineageService({ resourceRepository, withTenantClient }) {
  if (!resourceRepository) throw new TypeError('createLineageService: resourceRepository is required');
  if (typeof withTenantClient !== 'function') {
    throw new TypeError('createLineageService: withTenantClient must be a function');
  }

  async function getLineage(accountId, resourceId) {
    return withTenantClient(accountId, async (client) => {
      const { found, lineage } = await resourceRepository.getLineage(client, accountId, resourceId);
      if (!found) {
        throw ApiError.notFound(`Resource ${resourceId} not found`);
      }
      return lineage;
    });
  }

  return { getLineage };
}

module.exports = { createLineageService };
