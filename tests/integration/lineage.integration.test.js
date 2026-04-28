'use strict';

const request = require('supertest');

let app;
let pool;
let signToken;

beforeAll(() => {
  process.env.PGDATABASE = process.env.PGDATABASE || 'procurifieddb_test';
  ({ createApp: app } = require('../../src/app'));
  ({ pool } = require('../../src/db/pool'));
  ({ signToken } = require('../../src/utils/jwt'));
  app = require('../../src/app').createApp();
});

afterAll(async () => {
  await pool.end();
});

function tokenFor(accountId) {
  return signToken({ accountId, userId: 'tester' });
}

describe('GET /resources/:id/lineage', () => {
  test('returns ancestor chain root → immediate parent', async () => {
    const res = await request(app)
      .get('/resources/3/lineage')
      .set('Authorization', `Bearer ${tokenFor(1)}`);

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ id: 3, lineage: [1, 2] });
  });

  test('returns empty lineage for a root resource', async () => {
    const res = await request(app)
      .get('/resources/1/lineage')
      .set('Authorization', `Bearer ${tokenFor(1)}`);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ id: 1, lineage: [] });
  });

  test('rejects requests without a token', async () => {
    const res = await request(app).get('/resources/3/lineage');
    expect(res.status).toBe(401);
  });

  test('does not expose another tenant\'s resource (RLS-enforced)', async () => {
    // Resource 100 belongs to account 2 ("Globex"), but we query with
    // account 1's token. Should be 404, not 200 with data.
    const res = await request(app)
      .get('/resources/100/lineage')
      .set('Authorization', `Bearer ${tokenFor(1)}`);
    expect(res.status).toBe(404);
  });

  test('Globex tenant can see its own lineage', async () => {
    const res = await request(app)
      .get('/resources/101/lineage')
      .set('Authorization', `Bearer ${tokenFor(2)}`);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ id: 101, lineage: [100] });
  });

  test('rejects malformed id', async () => {
    const res = await request(app)
      .get('/resources/abc/lineage')
      .set('Authorization', `Bearer ${tokenFor(1)}`);
    expect(res.status).toBe(400);
  });
});
