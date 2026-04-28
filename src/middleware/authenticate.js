'use strict';

const { verifyToken } = require('../utils/jwt');
const ApiError = require('../utils/ApiError');

/**
 * Express middleware that:
 *   1. Extracts a Bearer token from the Authorization header.
 *   2. Verifies signature, issuer, audience and expiry.
 *   3. Attaches a typed tenant context to req.auth.
 *
 * Downstream handlers must use req.auth.accountId for any DB access.
 * See `withTenantClient` for the DB-level enforcement.
 */
function authenticate(req, _res, next) {
  const header = req.headers.authorization || '';
  const [scheme, token] = header.split(' ');
  if (scheme !== 'Bearer' || !token) {
    return next(ApiError.unauthorized('Missing or malformed Authorization header'));
  }

  const payload = verifyToken(token); // throws ApiError on failure

  if (!Number.isInteger(payload.accountId) || payload.accountId <= 0) {
    return next(ApiError.unauthorized('Token missing accountId claim'));
  }

  req.auth = {
    accountId: payload.accountId,
    userId: payload.sub,
    role: payload.role || 'member',
    raw: payload,
  };
  next();
}

module.exports = authenticate;
