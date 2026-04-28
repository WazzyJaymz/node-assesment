'use strict';

/**
 * Centralised, validated runtime configuration.
 *
 * We fail fast at boot when required vars are missing or malformed -
 * better than mysterious runtime errors deep in a request.
 */

require('dotenv').config();
const { z } = require('zod');

const schema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().positive().default(3000),
  LOG_LEVEL: z.string().default('info'),

  PGHOST: z.string().default('localhost'),
  PGPORT: z.coerce.number().int().positive().default(5432),
  PGUSER: z.string().default('procurified'),
  PGPASSWORD: z.string().default('procurified'),
  PGDATABASE: z.string().default('procurifieddb'),
  PG_POOL_MAX: z.coerce.number().int().positive().default(10),
  PG_IDLE_TIMEOUT_MS: z.coerce.number().int().nonnegative().default(30_000),
  PG_CONNECTION_TIMEOUT_MS: z.coerce.number().int().nonnegative().default(5_000),

  JWT_SECRET: z.string().min(16, 'JWT_SECRET must be at least 16 chars'),
  JWT_ISSUER: z.string().default('procurified-backend'),
  JWT_AUDIENCE: z.string().default('procurified-clients'),
  JWT_EXPIRES_IN: z.string().default('1h'),

  DEV_TOKEN_ENABLED: z
    .string()
    .default('false')
    .transform((v) => v === 'true'),

  CORS_ORIGIN: z.string().default('*'),
  RECALC_CONCURRENCY: z.coerce.number().int().positive().default(8),

  // Hard cap on resource lineage depth. Belt-and-braces alongside the
  // recursive CTE's CYCLE clause: even a non-cyclical pathological tree
  // will not run unbounded. 64 is generous for any realistic hierarchy.
  LINEAGE_MAX_DEPTH: z.coerce.number().int().positive().max(1000).default(64),
});

// Provide a forgiving default JWT_SECRET in dev/test so newcomers can
// `npm test` without writing a .env. In production, refuse to boot
// without a real secret.
if (!process.env.JWT_SECRET && process.env.NODE_ENV !== 'production') {
  process.env.JWT_SECRET = 'dev-only-insecure-secret-change-me-please-32chars';
}

const parsed = schema.safeParse(process.env);
if (!parsed.success) {
  // eslint-disable-next-line no-console
  console.error('Invalid environment configuration:', parsed.error.flatten().fieldErrors);
  process.exit(1);
}

module.exports = Object.freeze(parsed.data);
