'use strict';

/**
 * Spec-literal entry point for Problem 2 Part B.
 *
 *   "Write a function called `recalculate(variableId)` that ... finds all
 *    calculations that reference that variable ... re-evaluates each of
 *    those calculations, and updates their `calculated_value` in the
 *    database accordingly."
 *
 * The internal `recalculationService.recalculate(accountId, variableId)`
 * is multi-tenant by design (every query is scoped to an account, both
 * via Postgres RLS and via explicit `account_id` filters). This thin
 * adapter resolves the variable's owning tenant on the caller's behalf
 * so the public function signature matches the spec exactly.
 *
 * Tenant resolution
 * -----------------
 * Variables sit behind RLS, so a connection without `app.current_account_id`
 * cannot see them. We acquire a privileged connection (no GUC), iterate
 * the (small, non-RLS) `accounts` table, and probe each tenant's view
 * of `variables` until we find the row. For deployments with very large
 * account counts this would become a SECURITY DEFINER helper instead;
 * for the assessment's scale (and for any reasonable tenancy size) the
 * O(n_accounts) probe is negligible and keeps this file portable.
 *
 * Errors
 * ------
 *   - TypeError       if `variableId` is not a positive integer.
 *   - E_VARIABLE_NOT_FOUND if no tenant owns the supplied id.
 *
 * Returns the same shape as the underlying service:
 *   { recomputed: number, failed: number, total: number }
 */

const { withPrivilegedClient } = require('../db/tenantContext');
const { createContainer } = require('../container');

async function resolveAccountIdForVariable(variableId) {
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
        'SELECT 1 FROM variables WHERE id = $1 LIMIT 1',
        [variableId]
      );
      if (rows.length > 0) return t.id;
    }
    return null;
  });
}

async function recalculate(variableId) {
  if (!Number.isInteger(variableId) || variableId <= 0) {
    throw new TypeError('recalculate: variableId must be a positive integer');
  }

  const accountId = await resolveAccountIdForVariable(variableId);
  if (accountId == null) {
    const err = new Error(`recalculate: variable ${variableId} not found`);
    err.code = 'E_VARIABLE_NOT_FOUND';
    throw err;
  }

  const { services } = createContainer();
  return services.recalculationService.recalculate(accountId, variableId);
}

module.exports = { recalculate, resolveAccountIdForVariable };
