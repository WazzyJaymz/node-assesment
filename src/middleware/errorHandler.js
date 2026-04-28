'use strict';

/**
 * Global error handler.
 *
 * Responsibilities
 * ----------------
 *   1. Translate `ApiError` instances into structured 4xx / 5xx JSON.
 *   2. Translate Postgres driver errors (constraint violations, etc.)
 *      into safe, user-facing 4xx responses without leaking SQL state.
 *   3. Catch *anything else* as a 500, log the original error with the
 *      request id so it can be correlated, but never echo internal
 *      details (no stack traces, no query strings, no PII).
 *
 * Logging
 * -------
 *   Pino is the structured logger of choice (see `config/logger.js`).
 *   We log:
 *     - 5xx errors at level `error` with the full err object,
 *     - 4xx errors at level `warn` (they are interesting in aggregate
 *       — a flood of 401s might be a credential-stuffing attempt)
 *       but not at `error` so they don't trip alerting.
 *
 * Response shape
 * --------------
 *   {
 *     "error": {
 *       "code":    "E_VALIDATION",      // stable application code
 *       "message": "Validation failed", // human-readable
 *       "details": { ... }              // optional, schema-driven
 *     },
 *     "requestId": "<uuid>"
 *   }
 *
 *   Clients should match on `code`, never on `message`.
 */

const ApiError = require('../utils/ApiError');
const logger = require('../config/logger');

/** Map well-known Postgres error codes to a user-safe ApiError. */
function pgErrorToApiError(err) {
  // pg driver attaches a `code` (sqlstate) to every server-side error.
  switch (err && err.code) {
    case '23505': // unique_violation
      return ApiError.conflict('A record with these values already exists', {
        code: 'E_DUPLICATE',
        details: { constraint: err.constraint },
      });
    case '23503': // foreign_key_violation
      return ApiError.conflict('Referenced record does not exist or is in use', {
        code: 'E_FOREIGN_KEY',
        details: { constraint: err.constraint },
      });
    case '23502': // not_null_violation
      return ApiError.badRequest('Required field is missing', {
        code: 'E_NOT_NULL',
        details: { column: err.column },
      });
    case '23514': // check_violation
      return ApiError.badRequest('Value violates a database check constraint', {
        code: 'E_CHECK',
        details: { constraint: err.constraint },
      });
    case '22P02': // invalid_text_representation
      return ApiError.badRequest('Invalid input syntax', { code: 'E_INVALID_INPUT' });
    default:
      return null;
  }
}

function asApiError(err) {
  if (err instanceof ApiError) return err;
  const pgMapped = pgErrorToApiError(err);
  if (pgMapped) return pgMapped;
  return null;
}

/* eslint-disable-next-line no-unused-vars */
function errorHandler(err, req, res, _next) {
  const apiError = asApiError(err);

  const baseLog = {
    requestId: req.id,
    method: req.method,
    path: req.path,
    accountId: req.auth && req.auth.accountId,
  };

  if (apiError) {
    if (apiError.status >= 500) {
      logger.error({ err, ...baseLog }, 'Server error');
    } else {
      logger.warn({ err: { name: err.name, message: err.message }, ...baseLog }, 'Client error');
    }
    return res.status(apiError.status).json({
      error: {
        code: apiError.code,
        message: apiError.message,
        ...(apiError.details ? { details: apiError.details } : {}),
      },
      requestId: req.id,
    });
  }

  // Unknown error → 500. Log everything; expose nothing.
  logger.error({ err, ...baseLog }, 'Unhandled error');
  return res.status(500).json({
    error: { code: 'E_INTERNAL', message: 'Internal Server Error' },
    requestId: req.id,
  });
}

module.exports = errorHandler;
module.exports.pgErrorToApiError = pgErrorToApiError;
