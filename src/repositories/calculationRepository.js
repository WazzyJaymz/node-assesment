'use strict';

/**
 * Repository for `calculations` and `calculation_dependencies`.
 *
 * Every method takes `accountId` and includes an explicit account filter
 * in WHERE / JOIN / RETURNING clauses as defence-in-depth on top of
 * Postgres Row-Level Security.
 *
 * Dependency edges (`calculation_dependencies`) inherit their tenant
 * scope through the `calculations` row they reference. We assert that
 * scope at write time (subselect into `calculations c WHERE c.account_id = $X`)
 * so a malicious or buggy caller cannot create a dependency edge that
 * crosses tenants — even if RLS were ever disabled.
 */

function rowToCalculation(row) {
  if (!row) return null;
  return {
    ...row,
    calculatedValue: row.calculatedValue == null ? null : Number(row.calculatedValue),
  };
}

function createCalculationRepository() {
  async function findById(client, accountId, id) {
    const { rows } = await client.query(
      `SELECT id, name, expression, calculated_value AS "calculatedValue",
              account_id AS "accountId"
       FROM calculations
       WHERE id = $1 AND account_id = $2`,
      [id, accountId]
    );
    return rowToCalculation(rows[0]);
  }

  async function create(client, { name, expression, accountId }) {
    const { rows } = await client.query(
      `INSERT INTO calculations (name, expression, account_id)
       VALUES ($1, $2, $3)
       RETURNING id, name, expression, calculated_value AS "calculatedValue",
                 account_id AS "accountId"`,
      [name, expression, accountId]
    );
    return rowToCalculation(rows[0]);
  }

  async function updateCalculatedValue(client, accountId, id, value) {
    const { rows } = await client.query(
      `UPDATE calculations
       SET calculated_value = $1
       WHERE id = $2 AND account_id = $3
       RETURNING id, name, expression, calculated_value AS "calculatedValue",
                 account_id AS "accountId"`,
      [value, id, accountId]
    );
    return rowToCalculation(rows[0]);
  }

  /**
   * Find every calculation that depends on a given variable, scoped to
   * the calling tenant. The JOIN ensures we never even consider edges
   * pointing at another tenant's calculations.
   */
  async function findCalculationsForVariable(client, accountId, variableId) {
    const { rows } = await client.query(
      `SELECT c.id, c.name, c.expression, c.calculated_value AS "calculatedValue",
              c.account_id AS "accountId"
       FROM calculations c
       INNER JOIN calculation_dependencies d ON d.calculation_id = c.id
       WHERE d.variable_id = $1 AND c.account_id = $2`,
      [variableId, accountId]
    );
    return rows.map(rowToCalculation);
  }

  /**
   * Replace the dependency edges for a calculation atomically.
   *
   * Every write is constrained by an EXISTS subselect that asserts both
   * the calculation and (where applicable) the variables belong to the
   * caller's tenant. The caller is responsible for being inside a
   * transaction.
   */
  async function setDependencies(client, accountId, calculationId, variableIds) {
    // Delete only edges whose calculation belongs to the caller. If the
    // calculation is somehow not theirs, nothing is deleted (silent
    // no-op rather than a leaked write).
    await client.query(
      `DELETE FROM calculation_dependencies
       WHERE calculation_id = $1
         AND EXISTS (
           SELECT 1 FROM calculations c
           WHERE c.id = $1 AND c.account_id = $2
         )`,
      [calculationId, accountId]
    );
    if (variableIds.length === 0) return;

    // Build a multi-row insert that explicitly checks both the
    // calculation and every variable belongs to the caller's tenant.
    // Each row carries explicit ::int casts because PostgreSQL cannot
    // infer column types from a parameterised VALUES expression.
    const values = [accountId];
    const rowPlaceholders = variableIds.map((vid, i) => {
      values.push(calculationId, vid);
      const calcParam = `$${i * 2 + 2}`;
      const varParam = `$${i * 2 + 3}`;
      return `(${calcParam}::int, ${varParam}::int)`;
    });

    await client.query(
      `INSERT INTO calculation_dependencies (calculation_id, variable_id)
       SELECT v.calc_id, v.var_id
       FROM (VALUES ${rowPlaceholders.join(', ')}) AS v(calc_id, var_id)
       WHERE EXISTS (
               SELECT 1 FROM calculations c
               WHERE c.id = v.calc_id AND c.account_id = $1
             )
         AND EXISTS (
               SELECT 1 FROM variables vr
               WHERE vr.id = v.var_id AND vr.account_id = $1
             )
       ON CONFLICT DO NOTHING`,
      values
    );
  }

  return {
    findById,
    create,
    updateCalculatedValue,
    findCalculationsForVariable,
    setDependencies,
  };
}

module.exports = { createCalculationRepository };
