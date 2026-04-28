'use strict';

/**
 * Repository for `singleresource`.
 *
 * Account scoping (defence-in-depth)
 * ----------------------------------
 *   Every method takes `accountId` and includes an explicit
 *   `account_id = $X` filter in its WHERE clause. This is on top of the
 *   Postgres Row-Level Security policies (`account_id = app_current_account_id()`)
 *   enforced at the database. Either layer alone would isolate tenants;
 *   running both means a bug in one cannot leak data through the other.
 *
 *   - The application-level filter is auditable in code review and
 *     readable to anyone unfamiliar with RLS.
 *   - RLS prevents leakage even if a future repo accidentally drops the
 *     filter or builds a SQL string incorrectly.
 *
 * Naming convention
 * -----------------
 *   Postgres columns are snake_case; we alias to camelCase at the SQL
 *   boundary (`AS "parentId"`) so the rest of the JS code stays in JS
 *   conventions.
 *
 * Recursive CTE safety
 * --------------------
 *   `WITH RECURSIVE … CYCLE` short-circuits cycles; an explicit depth
 *   cap (`maxLineageDepth`) prevents unbounded acyclic walks.
 */

const ApiError = require('../utils/ApiError');

const DEFAULT_MAX_LINEAGE_DEPTH = 64;

function createResourceRepository({ maxLineageDepth = DEFAULT_MAX_LINEAGE_DEPTH } = {}) {
  if (!Number.isInteger(maxLineageDepth) || maxLineageDepth <= 0) {
    throw new TypeError('createResourceRepository: maxLineageDepth must be a positive integer');
  }

  /**
   * Fetch all ancestors of `resourceId` for `accountId` in a SINGLE
   * round-trip.
   *
   * Both the anchor and the recursive step include `account_id = $3`
   * filters so the walk never crosses tenant boundaries even if RLS is
   * disabled. Combined with `CYCLE` and the depth cap this is the most
   * defensive lineage query we can ship.
   */
  async function getLineage(client, accountId, resourceId) {
    const sql = `
      WITH RECURSIVE ancestors AS (
        -- Anchor: the resource itself, scoped to the calling tenant.
        SELECT id, parent_id, 0 AS depth, TRUE AS is_anchor
        FROM singleresource
        WHERE id = $1 AND account_id = $3

        UNION ALL

        -- Recursive step: walk parent_id upward, never crossing the
        -- tenant boundary, capped at $2 levels of depth.
        SELECT r.id, r.parent_id, a.depth + 1, FALSE
        FROM singleresource r
        INNER JOIN ancestors a ON a.parent_id = r.id
        WHERE a.depth < $2 AND r.account_id = $3
      )
      CYCLE id SET is_cycle USING path
      SELECT id, parent_id AS "parentId", depth, is_cycle AS "isCycle", is_anchor AS "isAnchor"
      FROM ancestors
      ORDER BY depth ASC;
    `;

    const { rows } = await client.query(sql, [resourceId, maxLineageDepth, accountId]);

    if (rows.length === 0) {
      return { found: false, lineage: [] };
    }

    const cycle = rows.find((r) => r.isCycle);
    if (cycle) {
      throw ApiError.unprocessable(
        `Resource lineage for ${resourceId} contains a cycle at id=${cycle.id}`,
        { code: 'E_LINEAGE_CYCLE', details: { resourceId, cycleId: cycle.id } }
      );
    }

    const deepest = rows[rows.length - 1];
    if (deepest.depth >= maxLineageDepth && deepest.parentId !== null) {
      throw ApiError.unprocessable(
        `Resource lineage for ${resourceId} exceeds the configured depth limit of ${maxLineageDepth}`,
        { code: 'E_LINEAGE_DEPTH_EXCEEDED', details: { resourceId, maxLineageDepth } }
      );
    }

    const ancestors = rows.filter((r) => !r.isAnchor);
    ancestors.sort((a, b) => b.depth - a.depth);
    return { found: true, lineage: ancestors.map((r) => r.id) };
  }

  async function findById(client, accountId, id) {
    const { rows } = await client.query(
      `SELECT id, name, parent_id AS "parentId", account_id AS "accountId"
       FROM singleresource WHERE id = $1 AND account_id = $2`,
      [id, accountId]
    );
    return rows[0] || null;
  }

  /**
   * Create a resource. The caller must pass `accountId` *and* it must
   * match the column on the row — Postgres RLS `WITH CHECK` rejects
   * inserts whose `account_id` doesn't match `app_current_account_id()`.
   */
  async function create(client, { name, parentId, accountId }) {
    const { rows } = await client.query(
      `INSERT INTO singleresource (name, parent_id, account_id)
       VALUES ($1, $2, $3)
       RETURNING id, name, parent_id AS "parentId", account_id AS "accountId"`,
      [name, parentId ?? null, accountId]
    );
    return rows[0];
  }

  return { getLineage, findById, create, maxLineageDepth };
}

module.exports = { createResourceRepository, DEFAULT_MAX_LINEAGE_DEPTH };
