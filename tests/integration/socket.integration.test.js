'use strict';

const http = require('node:http');
const { io: Client } = require('socket.io-client');

let pool;
let signToken;
let attachIo;
let container;
let createApp;
let server;
let port;

beforeAll((done) => {
  process.env.PGDATABASE = process.env.PGDATABASE || 'procurifieddb_test';
  ({ pool } = require('../../src/db/pool'));
  ({ signToken } = require('../../src/utils/jwt'));
  ({ attachIo } = require('../../src/realtime/socket'));
  ({ createApp } = require('../../src/app'));
  const { createContainer } = require('../../src/container');
  container = createContainer();

  container.services.recalculationService.start();
  const app = createApp({ container });
  server = http.createServer(app);
  attachIo(server, { eventBus: container.bus, events: container.Events });
  server.listen(0, () => {
    port = server.address().port;
    done();
  });
});

afterAll(async () => {
  container.services.recalculationService.stop();
  await new Promise((r) => server.close(r));
  await pool.end();
});

describe('Socket.IO realtime', () => {
  test('rejects unauthenticated handshake', (done) => {
    const sock = Client(`http://localhost:${port}`, {
      reconnection: false,
      auth: {},
      transports: ['websocket'],
    });
    sock.on('connect_error', (err) => {
      expect(err).toBeTruthy();
      sock.close();
      done();
    });
    sock.on('connect', () => {
      sock.close();
      done(new Error('expected connection to be rejected'));
    });
  });

  test('emits calculation.updated to the tenant room only', async () => {
    const tokenA = signToken({ accountId: 1, userId: 'a' });
    const tokenB = signToken({ accountId: 2, userId: 'b' });

    const sockA = Client(`http://localhost:${port}`, {
      reconnection: false,
      auth: { token: tokenA },
      transports: ['websocket'],
    });
    const sockB = Client(`http://localhost:${port}`, {
      reconnection: false,
      auth: { token: tokenB },
      transports: ['websocket'],
    });

    await Promise.all([
      new Promise((res, rej) => {
        sockA.on('connect', res);
        sockA.on('connect_error', rej);
      }),
      new Promise((res, rej) => {
        sockB.on('connect', res);
        sockB.on('connect_error', rej);
      }),
    ]);

    const sawA = new Promise((resolve) => {
      sockA.on('calculation.updated', (p) => resolve(p));
    });
    let bGotEvent = false;
    sockB.on('calculation.updated', () => { bGotEvent = true; });

    // Trigger via the bus directly.
    const { bus, Events } = require('../../src/events/eventBus');
    bus.emit(Events.CalculationUpdated, {
      accountId: 1,
      calculationId: 999,
      calculatedValue: 42,
      expression: '{ "id": 1 } + 1',
    });

    const payload = await sawA;
    expect(payload.calculationId).toBe(999);
    expect(payload.calculatedValue).toBe(42);

    // Give the bus a tick to confirm B did NOT receive the event.
    await new Promise((r) => setTimeout(r, 100));
    expect(bGotEvent).toBe(false);

    sockA.close();
    sockB.close();
  });
});
