'use strict';

/**
 * Variable controller. Inputs are pre-validated by Zod middleware:
 *   - `req.params.id` is already a positive integer
 *   - `req.body.value` is already a finite number
 */

function createVariableController({ variableService }) {
  if (!variableService) throw new TypeError('createVariableController: variableService is required');

  async function getOne(req, res) {
    const variable = await variableService.getById(req.auth.accountId, req.params.id);
    res.json(variable);
  }

  async function update(req, res) {
    const updated = await variableService.updateValue(
      req.auth.accountId,
      req.params.id,
      req.body.value
    );
    res.json(updated);
  }

  return { getOne, update };
}

module.exports = { createVariableController };
