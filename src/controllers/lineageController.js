'use strict';

/**
 * Lineage controller.
 *
 * Pure HTTP boundary: the route's Zod middleware has already coerced
 * `req.params.id` to a positive integer and verified `req.auth.accountId`
 * is present (via `authenticate`). All this controller does is delegate
 * to the service and shape the response.
 */

function createLineageController({ lineageService }) {
  if (!lineageService) throw new TypeError('createLineageController: lineageService is required');

  async function getLineage(req, res) {
    const { id } = req.params;
    const lineage = await lineageService.getLineage(req.auth.accountId, id);
    res.json({ id, lineage });
  }

  return { getLineage };
}

module.exports = { createLineageController };
