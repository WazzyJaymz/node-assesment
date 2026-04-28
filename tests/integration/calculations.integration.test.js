'use strict';

const request = require('supertest');

let app;
let pool;
let signToken;
let bus;
let Events;
let container;

beforeAll(() => {
  process.env.PGDATABASE = process.env.PGDATABASE || 'procurifieddb_test';
  ({ pool } = require('../../src/db/pool'));
  ({ signToken } = require('../../src/utils/jwt'));
  const { createContainer } = require('../../src/container');
  container = createContainer();
  bus = container.bus;
  Events = container.Events;
  container.services.recalculationService.start();
  app = require('../../src/app').createApp({ container });
});

afterAll(async () => {
  container.services.recalculationService.stop();
  await pool.end();
});

function tokenFor(accountId) {
  return signToken({ accountId, userId: 'tester' });
}

describe('Calculations API', () => {
  test('GET /calculations/:id returns the seeded calculation', async () => {
    const res = await request(app)
      .get('/calculations/1')
      .set('Authorization', `Bearer ${tokenFor(1)}`);
    expect(res.status).toBe(200);
    expect(res.body.id).toBe(1);
    // 2.5 + 10 * 2 = 22.5
    expect(res.body.calculatedValue).toBe(22.5);
  });

  test('POST /calculations creates and evaluates a calculation', async () => {
    const res = await request(app)
      .post('/calculations')
      .set('Authorization', `Bearer ${tokenFor(1)}`)
      .send({
        name: 'Doubled Base',
        expression: '{ "id": 1, "name": "baseRate" } * 2',
      });
    expect(res.status).toBe(201);
    expect(res.body.calculatedValue).toBe(5); // 2.5 * 2
  });

  test('POST /calculations/:id/evaluate recomputes', async () => {
    const res = await request(app)
      .post('/calculations/2/evaluate')
      .set('Authorization', `Bearer ${tokenFor(1)}`);
    expect(res.status).toBe(200);
    // 2.5 * 10 + 5 = 30
    expect(res.body.calculatedValue).toBe(30);
  });

  test('rejects an expression with an unknown variable id', async () => {
    const res = await request(app)
      .post('/calculations')
      .set('Authorization', `Bearer ${tokenFor(1)}`)
      .send({
        name: 'Bad ref',
        expression: '{ "id": 99999 } + 1',
      });
    expect(res.status).toBe(422);
  });

  test('rejects malformed expressions', async () => {
    const res = await request(app)
      .post('/calculations')
      .set('Authorization', `Bearer ${tokenFor(1)}`)
      .send({ name: 'Bad', expression: '1 + 2' }); // no JSON ref
    expect(res.status).toBe(400);
  });

  test('PUT /variables/:id triggers asynchronous recalculation', async () => {
    // Listen for the recalculation result emitted on the event bus.
    const seen = new Promise((resolve) => {
      const onEvent = (payload) => {
        if (payload.calculationId === 1) {
          bus.off(Events.CalculationUpdated, onEvent);
          resolve(payload);
        }
      };
      bus.on(Events.CalculationUpdated, onEvent);
    });

    const res = await request(app)
      .put('/variables/1')
      .set('Authorization', `Bearer ${tokenFor(1)}`)
      .send({ value: 4 });
    expect(res.status).toBe(200);
    expect(res.body.value).toBe(4);

    const event = await Promise.race([
      seen,
      new Promise((_r, reject) => setTimeout(() => reject(new Error('timeout')), 5000)),
    ]);
    // 4 + 10 * 2 = 24
    expect(event.calculatedValue).toBe(24);
  });

  test('cannot evaluate a cross-tenant calculation', async () => {
    // Calculation 1 belongs to account 1. Token for account 2 → 404.
    const res = await request(app)
      .post('/calculations/1/evaluate')
      .set('Authorization', `Bearer ${tokenFor(2)}`);
    expect(res.status).toBe(404);
  });
});
