'use strict';

/**
 * Router factory.
 *
 * Hardening responsibilities applied here (declaratively):
 *   1. Authentication: all tenant-scoped routes mount below
 *      `authenticate`, which verifies the JWT and attaches `req.auth`.
 *   2. Validation: every route declares the Zod schemas its inputs
 *      must satisfy. Invalid requests never reach the controller.
 *   3. Async safety: every controller is wrapped in `asyncHandler` so
 *      a thrown promise is forwarded to the error middleware instead
 *      of crashing the process.
 *
 * Anything that survives this pipeline is guaranteed to be:
 *   - From an authenticated tenant (`req.auth.accountId`),
 *   - With a body/params/query of the expected shape (typed).
 *
 * The `@openapi` JSDoc blocks below are the single source of truth for
 * the Swagger UI mounted at `/api-docs`. Component schemas (request
 * bodies) referenced via `$ref` are derived from the Zod validators in
 * `src/schemas/index.js` — see `src/docs/openapi.js` for how that
 * derivation happens. This means the documented payload constraints
 * cannot drift from the runtime validation.
 */

const express = require('express');
const asyncHandler = require('../middleware/asyncHandler');
const validate = require('../middleware/validate');
const {
  idParamSchema,
  createCalculationBodySchema,
  updateVariableBodySchema,
  devTokenBodySchema,
} = require('../schemas');

function createRouter({ controllers, authenticate }) {
  if (!controllers) throw new TypeError('createRouter: controllers is required');
  if (typeof authenticate !== 'function') {
    throw new TypeError('createRouter: authenticate middleware is required');
  }

  const { auth, lineage, variable, calculation } = controllers;
  if (!auth || !lineage || !variable || !calculation) {
    throw new TypeError('createRouter: controllers must include auth, lineage, variable, calculation');
  }

  const router = express.Router();

  /**
   * @openapi
   * /health:
   *   get:
   *     tags: [Health]
   *     summary: Liveness probe
   *     description: Returns 200 as long as the process is up. The only fully public route.
   *     security: []
   *     responses:
   *       '200':
   *         description: Service is healthy.
   *         content:
   *           application/json:
   *             schema: { $ref: '#/components/schemas/Health' }
   *             example: { status: ok }
   */
  router.get('/health', (_req, res) => res.json({ status: 'ok' }));

  /**
   * @openapi
   * /auth/dev-token:
   *   post:
   *     tags: [Auth]
   *     summary: Mint a dev JWT (DEV_TOKEN_ENABLED + non-production only)
   *     description: |
   *       Returns a signed JWT scoped to the supplied `accountId`. Disabled
   *       in production; in real deployments tokens come from your IdP.
   *       The body shape mirrors the `DevTokenBody` schema, which is itself
   *       derived from the Zod validator in `src/schemas/index.js`.
   *     security: []
   *     requestBody:
   *       required: true
   *       content:
   *         application/json:
   *           schema: { $ref: '#/components/schemas/DevTokenBody' }
   *           example:
   *             accountId: 1
   *             userId: demo
   *             role: member
   *     responses:
   *       '200':
   *         description: Token minted.
   *         content:
   *           application/json:
   *             schema: { $ref: '#/components/schemas/DevTokenResponse' }
   *       '400': { $ref: '#/components/responses/BadRequest' }
   *       '403': { $ref: '#/components/responses/Forbidden' }
   */
  router.post(
    '/auth/dev-token',
    validate({ body: devTokenBodySchema }),
    asyncHandler(auth.devToken)
  );

  // Everything below requires a verified JWT.
  router.use(authenticate);

  /**
   * @openapi
   * /resources/{id}/lineage:
   *   get:
   *     tags: [Lineage]
   *     summary: Resource lineage (Problem 1)
   *     description: |
   *       Returns the ancestor chain for a resource as an array of ids,
   *       ordered from the root (oldest ancestor) to the immediate
   *       parent. Implemented as a single recursive CTE with `CYCLE` and
   *       a depth cap (see README §2.1).
   *     parameters:
   *       - in: path
   *         name: id
   *         required: true
   *         description: Positive 32-bit integer resource id.
   *         schema: { type: integer, minimum: 1, example: 3 }
   *     responses:
   *       '200':
   *         description: Lineage resolved.
   *         content:
   *           application/json:
   *             schema: { $ref: '#/components/schemas/LineageResponse' }
   *             examples:
   *               specExample:
   *                 summary: Spec example (id=3 → [1, 2])
   *                 value: { id: 3, lineage: [1, 2] }
   *               root:
   *                 summary: Root resource
   *                 value: { id: 1, lineage: [] }
   *       '400': { $ref: '#/components/responses/BadRequest' }
   *       '401': { $ref: '#/components/responses/Unauthorized' }
   *       '404': { $ref: '#/components/responses/NotFound' }
   */
  router.get(
    '/resources/:id/lineage',
    validate({ params: idParamSchema }),
    asyncHandler(lineage.getLineage)
  );

  /**
   * @openapi
   * /variables/{id}:
   *   get:
   *     tags: [Variables]
   *     summary: Read a variable
   *     parameters:
   *       - in: path
   *         name: id
   *         required: true
   *         schema: { type: integer, minimum: 1, example: 1 }
   *     responses:
   *       '200':
   *         description: Variable record.
   *         content:
   *           application/json:
   *             schema: { $ref: '#/components/schemas/Variable' }
   *       '400': { $ref: '#/components/responses/BadRequest' }
   *       '401': { $ref: '#/components/responses/Unauthorized' }
   *       '404': { $ref: '#/components/responses/NotFound' }
   *   put:
   *     tags: [Variables]
   *     summary: Update a variable's value (triggers asynchronous recalculation)
   *     description: |
   *       Persists the new value and emits `variable.updated` on the
   *       internal event bus. The recalculation observer subscribes to
   *       this event and re-evaluates every dependent calculation; the
   *       HTTP request returns immediately, so callers should subscribe
   *       to Socket.IO `calculation.updated` events for downstream
   *       updates.
   *     parameters:
   *       - in: path
   *         name: id
   *         required: true
   *         schema: { type: integer, minimum: 1, example: 1 }
   *     requestBody:
   *       required: true
   *       content:
   *         application/json:
   *           schema: { $ref: '#/components/schemas/UpdateVariableBody' }
   *           example: { value: 4 }
   *     responses:
   *       '200':
   *         description: Variable updated.
   *         content:
   *           application/json:
   *             schema: { $ref: '#/components/schemas/Variable' }
   *       '400': { $ref: '#/components/responses/BadRequest' }
   *       '401': { $ref: '#/components/responses/Unauthorized' }
   *       '404': { $ref: '#/components/responses/NotFound' }
   */
  router.get(
    '/variables/:id',
    validate({ params: idParamSchema }),
    asyncHandler(variable.getOne)
  );
  router.put(
    '/variables/:id',
    validate({ params: idParamSchema, body: updateVariableBodySchema }),
    asyncHandler(variable.update)
  );

  /**
   * @openapi
   * /calculations/{id}:
   *   get:
   *     tags: [Calculations]
   *     summary: Read a calculation (with its persisted calculatedValue)
   *     parameters:
   *       - in: path
   *         name: id
   *         required: true
   *         schema: { type: integer, minimum: 1, example: 1 }
   *     responses:
   *       '200':
   *         description: Calculation record.
   *         content:
   *           application/json:
   *             schema: { $ref: '#/components/schemas/Calculation' }
   *       '400': { $ref: '#/components/responses/BadRequest' }
   *       '401': { $ref: '#/components/responses/Unauthorized' }
   *       '404': { $ref: '#/components/responses/NotFound' }
   *
   * /calculations:
   *   post:
   *     tags: [Calculations]
   *     summary: Create and evaluate a calculation (Problem 2A)
   *     description: |
   *       Parses the expression, looks up referenced variables, evaluates
   *       arithmetic in our own AST interpreter (no `eval`, no
   *       `mathjs.evaluate`), and stores the result in `calculated_value`.
   *     requestBody:
   *       required: true
   *       content:
   *         application/json:
   *           schema: { $ref: '#/components/schemas/CreateCalculationBody' }
   *           example:
   *             name: Doubled Base Rate
   *             expression: '{ "id": 1, "name": "baseRate" } * 2'
   *     responses:
   *       '201':
   *         description: Created and evaluated.
   *         content:
   *           application/json:
   *             schema: { $ref: '#/components/schemas/Calculation' }
   *       '400': { $ref: '#/components/responses/BadRequest' }
   *       '401': { $ref: '#/components/responses/Unauthorized' }
   *       '422': { $ref: '#/components/responses/Unprocessable' }
   *
   * /calculations/{id}/evaluate:
   *   post:
   *     tags: [Calculations]
   *     summary: Re-evaluate an existing calculation
   *     parameters:
   *       - in: path
   *         name: id
   *         required: true
   *         schema: { type: integer, minimum: 1, example: 1 }
   *     responses:
   *       '200':
   *         description: Re-evaluated; returns the updated row.
   *         content:
   *           application/json:
   *             schema: { $ref: '#/components/schemas/EvaluateResponse' }
   *             example: { id: 1, calculatedValue: 22.5 }
   *       '400': { $ref: '#/components/responses/BadRequest' }
   *       '401': { $ref: '#/components/responses/Unauthorized' }
   *       '404': { $ref: '#/components/responses/NotFound' }
   *       '422': { $ref: '#/components/responses/Unprocessable' }
   */
  router.get(
    '/calculations/:id',
    validate({ params: idParamSchema }),
    asyncHandler(calculation.getOne)
  );
  router.post(
    '/calculations',
    validate({ body: createCalculationBodySchema }),
    asyncHandler(calculation.create)
  );
  router.post(
    '/calculations/:id/evaluate',
    validate({ params: idParamSchema }),
    asyncHandler(calculation.evaluate)
  );

  return router;
}

module.exports = { createRouter };
