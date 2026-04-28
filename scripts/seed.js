#!/usr/bin/env node
'use strict';

/**
 * Apply SQL seeds and then backfill calculation_dependencies + initial
 * calculated_value for every seeded calculation. We compute dependencies
 * here (rather than only in the running app) so that a freshly migrated
 * DB is immediately useful for manual exploration and for tests.
 */

require('dotenv').config();
const fs = require('node:fs');
const path = require('node:path');
const { Client } = require('pg');

const { extractVariableRefs } = require('../src/services/expressionParser');
const { evaluateExpression } = require('../src/services/expressionEvaluator');

async function main() {
  const dir = path.resolve(__dirname, '..', 'db', 'seeds');
  const files = fs.readdirSync(dir).filter((f) => f.endsWith('.sql')).sort();

  const client = new Client({
    host: process.env.PGHOST,
    port: Number(process.env.PGPORT || 5432),
    user: process.env.PGUSER,
    password: process.env.PGPASSWORD,
    database: process.env.PGDATABASE,
  });
  await client.connect();
  try {
    for (const file of files) {
      const sql = fs.readFileSync(path.join(dir, file), 'utf8');
      console.log(`[seed] applying ${file}`);
      await client.query(sql);
    }

    console.log('[seed] backfilling calculation_dependencies and calculated_value');
    // Fetch calcs across tenants once with no tenant context (we need it for
    // the loop below). The seed file just executed has FORCE RLS on, so we
    // briefly bypass via a privileged read by setting the GUC per row.
    // First step: list all calcs, regardless of tenant. We do this by
    // iterating tenants discovered from accounts.
    const { rows: tenants } = await client.query('SELECT id FROM accounts ORDER BY id');
    for (const t of tenants) {
      // Set the per-session tenant GUC so RLS policies allow this account's
      // calcs (and only this account's calcs).
      await client.query("SELECT set_config('app.current_account_id', $1, false)", [String(t.id)]);

      const { rows: calcs } = await client.query(
        'SELECT id, expression, account_id FROM calculations'
      );
      for (const c of calcs) {
        const refs = extractVariableRefs(c.expression);
        await client.query('DELETE FROM calculation_dependencies WHERE calculation_id = $1', [c.id]);
        for (const r of refs) {
          await client.query(
            `INSERT INTO calculation_dependencies (calculation_id, variable_id)
             VALUES ($1, $2) ON CONFLICT DO NOTHING`,
            [c.id, r.id]
          );
        }

        const ids = refs.map((r) => r.id);
        let scope = {};
        if (ids.length > 0) {
          const { rows: vars } = await client.query(
            `SELECT id, value FROM variables
             WHERE id = ANY($1::int[]) AND account_id = $2`,
            [ids, c.account_id]
          );
          scope = Object.fromEntries(vars.map((v) => [v.id, Number(v.value)]));
        }
        const value = evaluateExpression(c.expression, scope);
        await client.query(
          'UPDATE calculations SET calculated_value = $1 WHERE id = $2',
          [value, c.id]
        );
      }
    }
    await client.query("SELECT set_config('app.current_account_id', '', false)");
    console.log('[seed] done');
  } finally {
    await client.end();
  }
}

main().catch((err) => {
  console.error('[seed] failed:', err);
  process.exit(1);
});
