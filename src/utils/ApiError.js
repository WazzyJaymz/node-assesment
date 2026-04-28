'use strict';

/**
 * Domain error with an HTTP status code. Anything thrown from a service
 * or controller as an `ApiError` is translated by the error middleware
 * into a structured JSON response. Anything else is treated as 500 and
 * logged with full stack.
 */
class ApiError extends Error {
  constructor(status, message, { code, details } = {}) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code || `E_${status}`;
    if (details !== undefined) this.details = details;
  }

  static badRequest(msg, opts) { return new ApiError(400, msg, opts); }
  static unauthorized(msg = 'Unauthorized', opts) { return new ApiError(401, msg, opts); }
  static forbidden(msg = 'Forbidden', opts) { return new ApiError(403, msg, opts); }
  static notFound(msg = 'Not found', opts) { return new ApiError(404, msg, opts); }
  static conflict(msg, opts) { return new ApiError(409, msg, opts); }
  static unprocessable(msg, opts) { return new ApiError(422, msg, opts); }
}

module.exports = ApiError;
