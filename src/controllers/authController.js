'use strict';

/**
 * Dev-only token mint endpoint. Disabled unless DEV_TOKEN_ENABLED=true
 * AND NODE_ENV !== 'production'. In production tokens come from the IdP.
 *
 * Body shape (`accountId`, optional `userId`/`role`) is pre-validated by
 * Zod middleware so the controller only needs to perform the policy
 * check (production guard) before signing the token.
 */

const ApiError = require('../utils/ApiError');

function createAuthController({ env, signToken }) {
  if (!env) throw new TypeError('createAuthController: env is required');
  if (typeof signToken !== 'function') {
    throw new TypeError('createAuthController: signToken must be a function');
  }

  function devToken(req, res) {
    if (env.NODE_ENV === 'production' || !env.DEV_TOKEN_ENABLED) {
      throw ApiError.forbidden('Dev token endpoint disabled');
    }
    const { accountId, userId = 'dev-user', role = 'member' } = req.body;
    const token = signToken({ accountId, userId, role });
    res.json({ token, accountId, userId, role });
  }

  return { devToken };
}

module.exports = { createAuthController };
