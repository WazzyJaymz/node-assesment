'use strict';

/**
 * Repository for `variables`.
 *
 * Every method takes `accountId` and adds `AND account_id = $X` to the
 * WHERE clause as defence-in-depth on top of Postgres Row-Level Security
 * (see `resourceRepository.js` for the rationale).
 */

function rowToVariable(row) {
  if (!row) return null;
  return { ...row, value: Number(row.value) };
}

function createVariableRepository() {
  async function findById(client, accountId, id) {
    const { rows } = await client.query(
      `SELECT id, name, value, account_id AS "accountId"
       FROM variables
       WHERE id = $1 AND account_id = $2`,
      [id, accountId]
    );
    return rowToVariable(rows[0]);
  }

  async function findByIds(client, accountId, ids) {
    if (!ids || ids.length === 0) return [];
    const { rows } = await client.query(
      `SELECT id, name, value, account_id AS "accountId"
       FROM variables
       WHERE id = ANY($1::int[]) AND account_id = $2`,
      [ids, accountId]
    );
    return rows.map(rowToVariable);
  }

  async function updateValue(client, accountId, id, value) {
    const { rows } = await client.query(
      `UPDATE variables
       SET value = $1
       WHERE id = $2 AND account_id = $3
       RETURNING id, name, value, account_id AS "accountId"`,
      [value, id, accountId]
    );
    return rowToVariable(rows[0]);
  }

  async function create(client, { name, value, accountId }) {
    const { rows } = await client.query(
      `INSERT INTO variables (name, value, account_id)
       VALUES ($1, $2, $3)
       RETURNING id, name, value, account_id AS "accountId"`,
      [name, value, accountId]
    );
    return rowToVariable(rows[0]);
  }

  return { findById, findByIds, updateValue, create };
}

module.exports = { createVariableRepository };
