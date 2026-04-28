'use strict';

/**
 * Apply schema + seeds to the test database before any integration
 * test runs. We use a dedicated DB (`procurifieddb_test`) so unit
 * data is isolated from local development.
 *
 * The setup is a no-op (skipped) if SKIP_DB_SETUP=true; useful when
 * running integration tests against a DB that's already been
 * provisioned (e.g. CI).
 */

const fs = require('node:fs');
const path = require('node:path');
const { Client } = require('pg');

module.exports = async () => {
  if (process.env.SKIP_DB_SETUP === 'true') return;

  // Default integration test DB. Overridable via env.
  process.env.PGDATABASE = process.env.PGDATABASE || 'procurifieddb_test';
  process.env.PGHOST = process.env.PGHOST || 'localhost';
  process.env.PGPORT = process.env.PGPORT || '5432';
  process.env.PGUSER = process.env.PGUSER || 'procurified';
  process.env.PGPASSWORD = process.env.PGPASSWORD || 'procurified';
  process.env.JWT_SECRET = process.env.JWT_SECRET || 'integration-test-secret-32-chars-minimum';

  // Connect to the maintenance DB to create the test DB if missing.
  const admin = new Client({
    host: process.env.PGHOST,
    port: Number(process.env.PGPORT),
    user: process.env.PGUSER,
    password: process.env.PGPASSWORD,
    database: 'postgres',
  });
  try {
    await admin.connect();
  } catch (err) {
    // eslint-disable-next-line no-console
    console.warn(
      `\n[integration] Could not connect to Postgres at ${process.env.PGHOST}:${process.env.PGPORT}. ` +
      'Start it with `npm run db:up` or set SKIP_DB_SETUP=true to skip.\n' +
      `Reason: ${err.message}`
    );
    throw err;
  }
  try {
    const { rows } = await admin.query(
      'SELECT 1 FROM pg_database WHERE datname = $1',
      [process.env.PGDATABASE]
    );
    if (rows.length === 0) {
      await admin.query(`CREATE DATABASE "${process.env.PGDATABASE}"`);
    }
  } finally {
    await admin.end();
  }

  // Apply migrations + seeds against the test DB.
  const target = new Client({
    host: process.env.PGHOST,
    port: Number(process.env.PGPORT),
    user: process.env.PGUSER,
    password: process.env.PGPASSWORD,
    database: process.env.PGDATABASE,
  });
  await target.connect();
  try {
    // Drop all our tables for a clean slate (test DB only).
    await target.query(`
      DROP TABLE IF EXISTS calculation_dependencies CASCADE;
      DROP TABLE IF EXISTS calculations CASCADE;
      DROP TABLE IF EXISTS variables CASCADE;
      DROP TABLE IF EXISTS singleresource CASCADE;
      DROP TABLE IF EXISTS accounts CASCADE;
      DROP FUNCTION IF EXISTS app_current_account_id() CASCADE;
      DROP FUNCTION IF EXISTS set_updated_at() CASCADE;
    `);

    const migrationsDir = path.resolve(__dirname, '..', '..', '..', 'db', 'migrations');
    const migrationFiles = fs.readdirSync(migrationsDir).filter((f) => f.endsWith('.sql')).sort();
    for (const f of migrationFiles) {
      await target.query(fs.readFileSync(path.join(migrationsDir, f), 'utf8'));
    }
    const seedsDir = path.resolve(__dirname, '..', '..', '..', 'db', 'seeds');
    const seedFiles = fs.readdirSync(seedsDir).filter((f) => f.endsWith('.sql')).sort();
    for (const f of seedFiles) {
      await target.query(fs.readFileSync(path.join(seedsDir, f), 'utf8'));
    }

    // Backfill calculation_dependencies + calculated_value for seeded calcs.
    // FORCE ROW LEVEL SECURITY is on, so we iterate per-tenant and set the
    // session GUC the policies expect.
    const { extractVariableRefs } = require('../../../src/services/expressionParser');
    const { evaluateExpression } = require('../../../src/services/expressionEvaluator');
    const { rows: tenants } = await target.query('SELECT id FROM accounts ORDER BY id');
    for (const t of tenants) {
      await target.query("SELECT set_config('app.current_account_id', $1, false)", [String(t.id)]);
      const { rows: calcs } = await target.query('SELECT id, expression, account_id FROM calculations');
      for (const c of calcs) {
        const refs = extractVariableRefs(c.expression);
        await target.query('DELETE FROM calculation_dependencies WHERE calculation_id = $1', [c.id]);
        for (const r of refs) {
          await target.query(
            `INSERT INTO calculation_dependencies (calculation_id, variable_id)
             VALUES ($1, $2) ON CONFLICT DO NOTHING`,
            [c.id, r.id]
          );
        }
        const ids = refs.map((r) => r.id);
        let scope = {};
        if (ids.length > 0) {
          const { rows: vars } = await target.query(
            'SELECT id, value FROM variables WHERE id = ANY($1::int[]) AND account_id = $2',
            [ids, c.account_id]
          );
          scope = Object.fromEntries(vars.map((v) => [v.id, Number(v.value)]));
        }
        const value = evaluateExpression(c.expression, scope);
        await target.query('UPDATE calculations SET calculated_value = $1 WHERE id = $2', [value, c.id]);
      }
    }
    await target.query("SELECT set_config('app.current_account_id', '', false)");
  } finally {
    await target.end();
  }
};
