'use strict';

/**
 * Wrap an async route handler so any thrown/rejected error is forwarded
 * to Express's error pipeline. Avoids `try/catch/next(err)` boilerplate
 * in every controller.
 */
module.exports = function asyncHandler(fn) {
  return function wrapped(req, res, next) {
    Promise.resolve(fn(req, res, next)).catch(next);
  };
};
