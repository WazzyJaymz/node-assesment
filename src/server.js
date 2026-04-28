'use strict';

const http = require('node:http');

const env = require('./config/env');
const logger = require('./config/logger');
const { createApp } = require('./app');
const { createContainer } = require('./container');
const { attachIo } = require('./realtime/socket');
const { shutdown: closePool } = require('./db/pool');

const container = createContainer();
const app = createApp({ container });
const server = http.createServer(app);

attachIo(server, { eventBus: container.bus, events: container.Events });
container.services.recalculationService.start();

server.listen(env.PORT, () => {
  logger.info({ port: env.PORT, env: env.NODE_ENV }, 'Server listening');
});

function gracefulShutdown(signal) {
  logger.info({ signal }, 'Shutting down');
  container.services.recalculationService.stop();
  server.close(async () => {
    await closePool();
    process.exit(0);
  });
  setTimeout(() => process.exit(1), 10_000).unref();
}

process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));
process.on('SIGINT', () => gracefulShutdown('SIGINT'));
process.on('unhandledRejection', (reason) => {
  logger.error({ err: reason }, 'Unhandled promise rejection');
});
process.on('uncaughtException', (err) => {
  logger.error({ err }, 'Uncaught exception');
  // Exit so a process supervisor (PM2/systemd/k8s) can restart us in
  // a known-good state.
  process.exit(1);
});
