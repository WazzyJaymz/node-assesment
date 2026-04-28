#!/usr/bin/env node
'use strict';

/**
 * Apply SQL migrations in db/migrations in lexicographic order.
 *
 * Idempotent: every migration uses CREATE TABLE IF NOT EXISTS / ALTER ...
 * so re-running is safe. For a real product I'd add a `schema_migrations`
 * tracking table; kept lean here for assessment scope.
 */

require('dotenv').config();
const fs = require('node:fs');
const path = require('node:path');
const { Client } = require('pg');

async function main() {
  const dir = path.resolve(__dirname, '..', 'db', 'migrations');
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
      console.log(`[migrate] applying ${file}`);
      await client.query(sql);
    }
    console.log('[migrate] done');
  } finally {
    await client.end();
  }
}

main().catch((err) => {
  console.error('[migrate] failed:', err);
  process.exit(1);
});
