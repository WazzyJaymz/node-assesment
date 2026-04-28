'use strict';

const { Pool } = require('pg');
const env = require('../config/env');
const logger = require('../config/logger');

/**
 * Single shared connection pool. The pool owns the heavy TCP handshake
 * cost and reuses connections across requests.
 */
const pool = new Pool({
  host: env.PGHOST,
  port: env.PGPORT,
  user: env.PGUSER,
  password: env.PGPASSWORD,
  database: env.PGDATABASE,
  max: env.PG_POOL_MAX,
  idleTimeoutMillis: env.PG_IDLE_TIMEOUT_MS,
  connectionTimeoutMillis: env.PG_CONNECTION_TIMEOUT_MS,
  // Postgres returns numeric/double precision as strings by default in
  // some configurations; we coerce DOUBLE PRECISION (oid 701) to Number
  // so calculations are arithmetic-ready.
});

pool.on('error', (err) => {
  logger.error({ err }, 'Idle Postgres client errored');
});

async function shutdown() {
  try {
    await pool.end();
  } catch (err) {
    logger.error({ err }, 'Error closing Postgres pool');
  }
}

module.exports = { pool, shutdown };
