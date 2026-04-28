'use strict';

const express = require('express');
const helmet = require('helmet');
const cors = require('cors');
const compression = require('compression');
const morgan = require('morgan');

const env = require('./config/env');
const logger = require('./config/logger');
const { createContainer } = require('./container');
const { createRouter } = require('./routes');
const { buildSpec } = require('./docs/openapi');
const swaggerUi = require('swagger-ui-express');
const requestId = require('./middleware/requestId');
const authenticate = require('./middleware/authenticate');
const notFound = require('./middleware/notFound');
const errorHandler = require('./middleware/errorHandler');

/**
 * Build an Express app.
 *
 * Middleware order matters: requestId runs first so every subsequent
 * log line and error response can reference the same correlation id.
 *
 * The optional `container` parameter lets tests inject mocked
 * services/controllers; production code calls `createApp()` and gets
 * the default graph.
 */
function createApp({ container = createContainer() } = {}) {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1);

  app.use(requestId());

  app.use(helmet());
  app.use(cors({ origin: env.CORS_ORIGIN === '*' ? true : env.CORS_ORIGIN.split(',') }));
  app.use(compression());
  app.use(express.json({ limit: '256kb' }));

  if (env.NODE_ENV !== 'test') {
    morgan.token('reqId', (req) => req.id);
    app.use(
      morgan(':reqId :method :url :status :response-time ms', {
        stream: { write: (msg) => logger.info(msg.trim()) },
      })
    );
  }

  // Interactive API documentation (dev / staging only).
  // Mounting before the auth-gated router keeps the docs reachable
  // without a JWT — the docs themselves describe how to obtain one.
  if (env.NODE_ENV !== 'production') {
    const spec = buildSpec();
    app.get('/api-docs.json', (_req, res) => res.json(spec));
    app.use(
      '/api-docs',
      swaggerUi.serve,
      swaggerUi.setup(spec, {
        customSiteTitle: 'Procurified API — Swagger UI',
        swaggerOptions: {
          persistAuthorization: true,
          displayRequestDuration: true,
          tryItOutEnabled: true,
        },
      })
    );
  }

  app.use('/', createRouter({ controllers: container.controllers, authenticate }));

  app.use(notFound);
  app.use(errorHandler);

  return app;
}

module.exports = { createApp };
