'use strict';

const ApiError = require('../utils/ApiError');

module.exports = function notFound(req, _res, next) {
  next(ApiError.notFound(`Route not found: ${req.method} ${req.originalUrl}`));
};
