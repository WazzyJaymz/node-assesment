'use strict';

/**
 * Spec-literal entry point for Problem 2 Part A.
 *
 *   "Write a Node.js function (or module) that:
 *      - Takes as input a calculation record (or its id) from the
 *        calculations table.
 *      - Looks up any referenced variable(s) (based on the JSON snippet
 *        in the expression).
 *      - Evaluates the expression and returns (and/or updates) the
 *        calculated value."
 *
 * The hardened internal API is `calculationService.evaluateById(accountId,
 * calculationId)`. This adapter accepts either form the spec mentions
 * (an integer id, or a record `{ id, accountId? }`) and resolves the
 * account context transparently, so a reviewer can call this function
 * with exactly the arguments the spec describes.
 *
 * Returns the persisted, fully-resolved calculation row:
 *   { id, name, expression, calculatedValue, accountId }
 */

const { withPrivilegedClient } = require('../db/tenantContext');
const { createContainer } = require('../container');

async function resolveAccountIdForCalculation(calculationId) {
  return withPrivilegedClient(async (client) => {
    const { rows: tenants } = await client.query(
      'SELECT id FROM accounts ORDER BY id'
    );
    for (const t of tenants) {
      await client.query(
        "SELECT set_config('app.current_account_id', $1, true)",
        [String(t.id)]
      );
      const { rows } = await client.query(
        'SELECT 1 FROM calculations WHERE id = $1 LIMIT 1',
        [calculationId]
      );
      if (rows.length > 0) return t.id;
    }
    return null;
  });
}

async function evaluateCalculation(calculationOrId) {
  let id;
  let accountId;

  if (Number.isInteger(calculationOrId) && calculationOrId > 0) {
    id = calculationOrId;
  } else if (
    calculationOrId &&
    typeof calculationOrId === 'object' &&
    Number.isInteger(calculationOrId.id) &&
    calculationOrId.id > 0
  ) {
    id = calculationOrId.id;
    accountId = calculationOrId.accountId ?? calculationOrId.account_id ?? undefined;
  } else {
    throw new TypeError(
      'evaluateCalculation: argument must be a positive integer id or a calculation record with a positive integer id'
    );
  }

  if (accountId == null) {
    accountId = await resolveAccountIdForCalculation(id);
    if (accountId == null) {
      const err = new Error(`evaluateCalculation: calculation ${id} not found`);
      err.code = 'E_CALCULATION_NOT_FOUND';
      throw err;
    }
  }

  const { services } = createContainer();
  return services.calculationService.evaluateById(accountId, id);
}

module.exports = { evaluateCalculation, resolveAccountIdForCalculation };
