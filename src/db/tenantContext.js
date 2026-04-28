'use strict';

const { pool } = require('./pool');
const logger = require('../config/logger');

/**
 * Run a unit of work with a Postgres connection that has the tenant GUC
 * (`app.current_account_id`) set. RLS policies then enforce isolation.
 *
 * Usage:
 *   await withTenantClient(accountId, async (client) => {
 *     return repo.findById(client, id);
 *   });
 *
 * Implementation notes:
 *   - We use `set_config(name, value, is_local)` with `is_local=true`
 *     inside a transaction so the setting is auto-cleared on COMMIT or
 *     ROLLBACK. This means a leaked connection cannot retain a stale
 *     tenant context (vs. plain SET which persists for the session).
 *   - Repository methods accept the `client` parameter so the caller
 *     owns the connection lifecycle and can compose multiple repo calls
 *     into a single transaction.
 */
async function withTenantClient(accountId, fn) {
  if (!Number.isInteger(accountId) || accountId <= 0) {
    throw new Error('withTenantClient: accountId must be a positive integer');
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query("SELECT set_config('app.current_account_id', $1, true)", [
      String(accountId),
    ]);
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    try {
      await client.query('ROLLBACK');
    } catch (rollbackErr) {
      logger.error({ err: rollbackErr }, 'Rollback failed');
    }
    throw err;
  } finally {
    client.release();
  }
}

/**
 * Privileged escape hatch used by infrastructure code (long-running workers
 * that legitimately need to operate across tenants).
 *
 * It does NOT set `app.current_account_id`. Because every tenant table is
 * declared with `ENABLE ROW LEVEL SECURITY ... FORCE ROW LEVEL SECURITY`,
 * even the table owner is subject to policies, so this client will see
 * zero rows from tenant tables until the caller sets the GUC themselves
 * (e.g. via `SELECT set_config('app.current_account_id', ...)`). That is
 * intentional: it forces every cross-tenant code path to be explicit
 * about which tenant it is acting as.
 */
async function withPrivilegedClient(fn) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    try { await client.query('ROLLBACK'); } catch (_e) { /* swallow */ }
    throw err;
  } finally {
    client.release();
  }
}

module.exports = { withTenantClient, withPrivilegedClient };
