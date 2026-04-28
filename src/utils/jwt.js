'use strict';

const jwt = require('jsonwebtoken');
const env = require('../config/env');
const ApiError = require('./ApiError');

/**
 * Sign a token with a tenant-scoped claim shape:
 *   { sub: userId, accountId, role, iss, aud, exp }
 *
 * `accountId` is the multi-tenancy boundary. Every authenticated request
 * is scoped to it (both at the application layer and via Postgres RLS).
 */
function signToken({ accountId, userId, role = 'member' }, opts = {}) {
  if (!Number.isInteger(accountId) || accountId <= 0) {
    throw new Error('signToken: accountId must be a positive integer');
  }
  return jwt.sign(
    { accountId, role },
    env.JWT_SECRET,
    {
      subject: String(userId ?? 'anonymous'),
      issuer: env.JWT_ISSUER,
      audience: env.JWT_AUDIENCE,
      expiresIn: opts.expiresIn || env.JWT_EXPIRES_IN,
    }
  );
}

function verifyToken(token) {
  try {
    return jwt.verify(token, env.JWT_SECRET, {
      issuer: env.JWT_ISSUER,
      audience: env.JWT_AUDIENCE,
    });
  } catch (err) {
    if (err.name === 'TokenExpiredError') {
      throw ApiError.unauthorized('Token expired', { code: 'E_TOKEN_EXPIRED' });
    }
    throw ApiError.unauthorized('Invalid token', { code: 'E_TOKEN_INVALID' });
  }
}

module.exports = { signToken, verifyToken };
