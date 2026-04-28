'use strict';

/**
 * Request-ID correlation middleware.
 *
 * Why
 *   * Every log line for a request should be tagged with the same id
 *     so an operator can trace one slow request through the controller,
 *     service, repository, and (eventually) the message bus.
 *   * If an upstream proxy already supplied an `X-Request-Id` we honour
 *     it (so traces line up across services). Otherwise we mint one.
 *   * The id is echoed back on the response so the client can include
 *     it in support tickets / alerting.
 *
 * Implementation: this is a tiny, dependency-free middleware so we
 * don't pull in a UUID library just for this. Node's built-in
 * `crypto.randomUUID()` is RFC 4122 v4.
 */

const { randomUUID } = require('node:crypto');

const HEADER = 'X-Request-Id';

function requestId() {
  return function requestIdMiddleware(req, res, next) {
    const incoming = req.headers[HEADER.toLowerCase()];
    const id = typeof incoming === 'string' && incoming.length > 0 && incoming.length <= 200
      ? incoming
      : randomUUID();
    req.id = id;
    res.setHeader(HEADER, id);
    next();
  };
}

module.exports = requestId;
module.exports.HEADER = HEADER;
