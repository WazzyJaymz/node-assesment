'use strict';

/**
 * Socket.IO transport.
 *
 *   - JWT validated in the connection handshake (`auth.token` or
 *     `Authorization: Bearer ...`). Connections without a valid tenant
 *     scope are rejected.
 *   - Each socket joins a per-tenant room (`account:<id>`). Calculation
 *     events are broadcast to that room only - never to siblings - so
 *     multi-tenant isolation extends from HTTP into the realtime layer.
 *   - We attach to the domain event bus once per Socket.IO server, not
 *     per connection, to avoid memory bloat under many clients.
 *
 * The eventBus + events catalogue are passed in by `attachIo` so this
 * module is testable with a fresh bus per test.
 */

const { Server } = require('socket.io');
const { verifyToken } = require('../utils/jwt');
const env = require('../config/env');
const logger = require('../config/logger');
const { bus: defaultBus, Events: DefaultEvents } = require('../events/eventBus');

let io;

function attachAuth(server) {
  server.use((socket, next) => {
    try {
      const token =
        socket.handshake?.auth?.token ||
        (socket.handshake?.headers?.authorization || '').replace(/^Bearer\s+/i, '');
      if (!token) return next(new Error('Missing token'));
      const payload = verifyToken(token);
      if (!Number.isInteger(payload.accountId) || payload.accountId <= 0) {
        return next(new Error('Invalid accountId'));
      }
      socket.data.accountId = payload.accountId;
      socket.data.userId = payload.sub;
      next();
    } catch (err) {
      next(err instanceof Error ? err : new Error('Auth failed'));
    }
  });
}

function bridgeBusToRooms(server, eventBus, events) {
  eventBus.on(events.CalculationUpdated, (payload) => {
    server.to(`account:${payload.accountId}`).emit('calculation.updated', payload);
  });
  eventBus.on(events.CalculationFailed, (payload) => {
    server.to(`account:${payload.accountId}`).emit('calculation.failed', payload);
  });
  eventBus.on(events.VariableUpdated, (payload) => {
    server.to(`account:${payload.accountId}`).emit('variable.updated', payload);
  });
}

function attachIo(httpServer, { eventBus = defaultBus, events = DefaultEvents } = {}) {
  io = new Server(httpServer, {
    cors: { origin: env.CORS_ORIGIN === '*' ? true : env.CORS_ORIGIN.split(',') },
  });

  attachAuth(io);

  io.on('connection', (socket) => {
    const room = `account:${socket.data.accountId}`;
    socket.join(room);
    logger.info(
      { socketId: socket.id, accountId: socket.data.accountId, userId: socket.data.userId },
      'Socket connected'
    );
    socket.on('disconnect', (reason) => {
      logger.info({ socketId: socket.id, reason }, 'Socket disconnected');
    });
  });

  bridgeBusToRooms(io, eventBus, events);
  return io;
}

function getIo() {
  return io;
}

module.exports = { attachIo, getIo };
