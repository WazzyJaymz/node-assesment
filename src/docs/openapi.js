'use strict';

/**
 * OpenAPI 3.0 specification builder.
 *
 * Two-source assembly
 * -------------------
 *   1. **Paths** are scanned from JSDoc `@openapi` blocks attached to the
 *      route definitions in `src/routes/index.js` (via `swagger-jsdoc`).
 *      Keeping the path docs *next to the routes* means they cannot
 *      silently rot when an endpoint is added or renamed.
 *
 *   2. **Component schemas** are derived from the Zod validation schemas
 *      in `src/schemas/index.js` using `zod-to-json-schema`. The exact
 *      same schema that rejects an invalid request body at runtime is
 *      what Swagger UI displays to the reader. There is no second copy
 *      to keep in sync, so "Swagger matches Zod" is structural — it is
 *      enforced by construction, not documentation.
 *
 * Defence-in-depth & multi-tenancy
 * --------------------------------
 *   - All authenticated endpoints declare a global `bearerAuth`
 *     security requirement. The dev-token mint and `/health` opt out
 *     explicitly with `security: []`.
 *   - The README's "API Documentation" section spells out that the
 *     interactive UI is **dev-only**: in production the route is gated
 *     by NODE_ENV !== 'production'.
 */

const path = require('node:path');
const swaggerJsdoc = require('swagger-jsdoc');
const { zodToJsonSchema } = require('zod-to-json-schema');

const schemas = require('../schemas');
const pkg = require('../../package.json');

function asJsonSchema(zodSchema, name) {
  // `zod-to-json-schema` emits draft-07 by default; OpenAPI 3.0 is a
  // close superset. We strip the `$schema` key (OpenAPI tooling rejects
  // it) and unwrap the named definition, returning a plain schema
  // object suitable for use under `components.schemas`.
  const out = zodToJsonSchema(zodSchema, {
    name,
    target: 'openApi3',
  });

  // zodToJsonSchema with target=openApi3 returns the schema directly,
  // either at the top level or under definitions[name]. We normalise
  // that here so callers get a single object.
  if (out && out.definitions && out.definitions[name]) {
    return out.definitions[name];
  }
  // The lib also returns `{ $schema, ...rest }` shapes in some versions;
  // strip $schema if present.
  // eslint-disable-next-line no-unused-vars
  const { $schema, definitions, ...rest } = out || {};
  return rest;
}

function buildComponentSchemas() {
  return {
    // Request bodies (mirrors of Zod schemas — structurally identical)
    CreateCalculationBody: asJsonSchema(
      schemas.createCalculationBodySchema,
      'CreateCalculationBody'
    ),
    UpdateVariableBody: asJsonSchema(
      schemas.updateVariableBodySchema,
      'UpdateVariableBody'
    ),
    DevTokenBody: asJsonSchema(schemas.devTokenBodySchema, 'DevTokenBody'),

    // Response shapes (hand-written; not user input, so not Zod-driven)
    Calculation: {
      type: 'object',
      properties: {
        id: { type: 'integer', example: 1 },
        name: { type: 'string', example: 'Simple Sum' },
        expression: {
          type: 'string',
          example: '{ "id": 1, "name": "baseRate" } + 10 * 2',
        },
        calculatedValue: {
          type: 'number',
          nullable: true,
          example: 22.5,
        },
        accountId: { type: 'integer', example: 1 },
      },
      required: ['id', 'name', 'expression', 'accountId'],
    },
    Variable: {
      type: 'object',
      properties: {
        id: { type: 'integer', example: 1 },
        name: { type: 'string', example: 'baseRate' },
        value: { type: 'number', example: 2.5 },
        accountId: { type: 'integer', example: 1 },
      },
      required: ['id', 'name', 'value', 'accountId'],
    },
    LineageResponse: {
      type: 'object',
      properties: {
        id: { type: 'integer', example: 3 },
        lineage: {
          type: 'array',
          items: { type: 'integer' },
          description:
            'Ancestor ids ordered from root → immediate parent (spec example: id=3 → [1, 2]).',
          example: [1, 2],
        },
      },
      required: ['id', 'lineage'],
    },
    DevTokenResponse: {
      type: 'object',
      properties: {
        token: { type: 'string', example: 'eyJhbGciOiJIUzI1NiJ9...' },
        accountId: { type: 'integer', example: 1 },
        userId: { type: 'string', example: 'demo' },
        role: { type: 'string', enum: ['admin', 'member', 'viewer'], example: 'member' },
      },
      required: ['token', 'accountId', 'userId', 'role'],
    },
    Health: {
      type: 'object',
      properties: { status: { type: 'string', example: 'ok' } },
      required: ['status'],
    },
    EvaluateResponse: {
      type: 'object',
      properties: {
        id: { type: 'integer', example: 1 },
        calculatedValue: { type: 'number', example: 22.5 },
      },
      required: ['id', 'calculatedValue'],
    },

    // Error envelope (matches the global error handler)
    ErrorResponse: {
      type: 'object',
      properties: {
        error: {
          type: 'object',
          properties: {
            code: { type: 'string', example: 'E_VALIDATION' },
            message: { type: 'string', example: 'Invalid input' },
            details: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  path: { type: 'string', example: 'body.expression' },
                  message: { type: 'string', example: 'expression must not be empty' },
                },
              },
            },
          },
          required: ['code', 'message'],
        },
        requestId: {
          type: 'string',
          example: 'f47ac10b-58cc-4372-a567-0e02b2c3d479',
        },
      },
      required: ['error'],
    },
  };
}

function buildSpec() {
  const componentSchemas = buildComponentSchemas();

  // Reusable response objects for common error codes.
  const responses = {
    BadRequest: {
      description: 'Validation failed (Zod rejected the request).',
      content: {
        'application/json': {
          schema: { $ref: '#/components/schemas/ErrorResponse' },
          examples: {
            validation: {
              summary: 'Zod validation error',
              value: {
                error: {
                  code: 'E_VALIDATION',
                  message: 'Invalid input',
                  details: [
                    { path: 'body.expression', message: 'expression must not be empty' },
                  ],
                },
                requestId: 'f47ac10b-58cc-4372-a567-0e02b2c3d479',
              },
            },
          },
        },
      },
    },
    Unauthorized: {
      description: 'Missing or invalid bearer token.',
      content: {
        'application/json': {
          schema: { $ref: '#/components/schemas/ErrorResponse' },
          examples: {
            missing: {
              summary: 'No Authorization header',
              value: {
                error: {
                  code: 'E_401',
                  message: 'Missing or malformed Authorization header',
                },
                requestId: 'f47ac10b-58cc-4372-a567-0e02b2c3d479',
              },
            },
          },
        },
      },
    },
    Forbidden: {
      description: 'Authenticated but not allowed to perform this action.',
      content: {
        'application/json': {
          schema: { $ref: '#/components/schemas/ErrorResponse' },
        },
      },
    },
    NotFound: {
      description:
        'Resource not found. With Row-Level Security on, cross-tenant misses also return 404 (never 403).',
      content: {
        'application/json': {
          schema: { $ref: '#/components/schemas/ErrorResponse' },
        },
      },
    },
    Unprocessable: {
      description:
        'Request was syntactically valid but cannot be carried out (e.g. expression references an unknown variable id).',
      content: {
        'application/json': {
          schema: { $ref: '#/components/schemas/ErrorResponse' },
        },
      },
    },
  };

  return swaggerJsdoc({
    failOnErrors: true,
    definition: {
      openapi: '3.0.3',
      info: {
        title: 'Procurified Backend Assessment API',
        version: pkg.version,
        description: [
          'JSON API implementing the Senior Backend Engineer assessment.',
          '',
          '**Multi-tenancy:** every authenticated request is scoped to the',
          '`accountId` claim in the JWT. Postgres Row-Level Security plus',
          'explicit `account_id` filters in every repository query make sure',
          "one tenant cannot see or mutate another tenant's rows.",
          '',
          '**Authentication:** all routes except `GET /health` and',
          '`POST /auth/dev-token` require `Authorization: Bearer <jwt>`.',
        ].join('\n'),
        contact: { name: 'Procurified Assessment' },
        license: { name: 'Internal' },
      },
      servers: [
        { url: 'http://localhost:3000', description: 'Local development' },
      ],
      tags: [
        { name: 'Health', description: 'Service liveness probes.' },
        { name: 'Auth', description: 'Token minting (dev-only).' },
        { name: 'Lineage', description: 'Resource lineage queries (Problem 1).' },
        { name: 'Variables', description: 'Variable read & update; updates trigger reactive recalculation.' },
        { name: 'Calculations', description: 'Expression evaluation (Problem 2A) and creation.' },
      ],
      components: {
        securitySchemes: {
          bearerAuth: {
            type: 'http',
            scheme: 'bearer',
            bearerFormat: 'JWT',
            description:
              'Paste a JWT minted by `POST /auth/dev-token` or `npm run token`.',
          },
        },
        schemas: componentSchemas,
        responses,
      },
      // Global default: every endpoint requires bearerAuth unless it
      // overrides with `security: []` in its JSDoc block.
      security: [{ bearerAuth: [] }],
    },
    apis: [path.resolve(__dirname, '..', 'routes', '*.js')],
  });
}

module.exports = { buildSpec, buildComponentSchemas, asJsonSchema };
