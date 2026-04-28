'use strict';

/**
 * Zod validation middleware.
 *
 * Usage:
 *   router.post('/calculations',
 *     validate({ body: createCalculationBodySchema }),
 *     asyncHandler(controllers.calculation.create)
 *   );
 *
 * Behaviour:
 *   - Each provided schema parses the matching `req` field. The parsed
 *     (and coerced) result replaces `req.params`/`req.body`/`req.query`
 *     so downstream code receives types it can trust.
 *   - On failure we forward a 400 ApiError with a `details` payload
 *     that lists the offending fields and messages. The global error
 *     handler renders it as a structured JSON body.
 *   - The schemas use `.strict()` so unknown fields are rejected; this
 *     keeps the API surface honest and prevents trojan parameters that
 *     might be silently picked up by a future code path.
 *
 * The middleware never touches authentication or authorisation: it runs
 * after `authenticate` so the request is already known to be from an
 * authenticated tenant.
 */

const { ZodError } = require('zod');

const ApiError = require('../utils/ApiError');

function formatZodError(err) {
  return err.issues.map((issue) => ({
    path: issue.path.join('.') || '(root)',
    code: issue.code,
    message: issue.message,
  }));
}

function validate({ params, body, query } = {}) {
  return function validateMiddleware(req, _res, next) {
    try {
      if (params) req.params = params.parse(req.params);
      if (body) req.body = body.parse(req.body);
      if (query) req.query = query.parse(req.query);
      next();
    } catch (err) {
      if (err instanceof ZodError) {
        return next(
          ApiError.badRequest('Validation failed', {
            code: 'E_VALIDATION',
            details: { issues: formatZodError(err) },
          })
        );
      }
      next(err);
    }
  };
}

module.exports = validate;
module.exports.formatZodError = formatZodError;
