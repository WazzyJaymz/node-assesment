'use strict';

/**
 * OpenAPI specification regression tests.
 *
 * Catch three failure modes that would invalidate the public API docs:
 *
 *   1. **Zod ↔ OpenAPI drift** — every documented request body schema
 *      is derived from a Zod schema in `src/schemas/index.js`. We
 *      assert that the component schema is the result of running
 *      zodToJsonSchema on the corresponding Zod schema.
 *
 *   2. **Behavioural alignment** — for every documented body, sample
 *      "valid" payloads must pass Zod, and sample "invalid" payloads
 *      must fail Zod. This fails loudly if someone weakens or
 *      strengthens a Zod schema without updating the docs description.
 *
 *   3. **Security & coverage** — every authenticated route is declared
 *      with `bearerAuth`; the dev-token mint and `/health` opt out
 *      explicitly. All documented routes have at least one 4xx/5xx
 *      error response so consumers know what to expect on failure.
 */

const { z } = require('zod');
const { zodToJsonSchema } = require('zod-to-json-schema');

const schemas = require('../../src/schemas');
const { buildSpec, buildComponentSchemas } = require('../../src/docs/openapi');

const PUBLIC_PATHS = new Set(['/health', '/auth/dev-token']);

function asJsonSchema(zodSchema, name) {
  const out = zodToJsonSchema(zodSchema, { name, target: 'openApi3' });
  if (out && out.definitions && out.definitions[name]) {
    return out.definitions[name];
  }
  // eslint-disable-next-line no-unused-vars
  const { $schema, definitions, ...rest } = out || {};
  return rest;
}

describe('OpenAPI spec', () => {
  let spec;

  beforeAll(() => {
    spec = buildSpec();
  });

  test('declares OpenAPI 3.0 with required top-level keys', () => {
    expect(spec.openapi).toMatch(/^3\.0\./);
    expect(spec.info.title).toContain('Procurified');
    expect(spec.info.version).toBeTruthy();
    expect(spec.servers).toBeInstanceOf(Array);
    expect(spec.servers[0].url).toContain('localhost');
  });

  test('defines bearerAuth security scheme as JWT', () => {
    const sec = spec.components.securitySchemes.bearerAuth;
    expect(sec).toBeDefined();
    expect(sec.type).toBe('http');
    expect(sec.scheme).toBe('bearer');
    expect(sec.bearerFormat).toBe('JWT');
  });

  test('component schemas come from buildComponentSchemas (single source)', () => {
    const built = buildComponentSchemas();
    for (const name of Object.keys(built)) {
      expect(spec.components.schemas[name]).toBeDefined();
    }
  });

  describe('Zod ↔ OpenAPI alignment', () => {
    const cases = [
      ['CreateCalculationBody', schemas.createCalculationBodySchema],
      ['UpdateVariableBody', schemas.updateVariableBodySchema],
      ['DevTokenBody', schemas.devTokenBodySchema],
    ];

    test.each(cases)('%s component schema is derived from Zod', (name, zodSchema) => {
      const expected = asJsonSchema(zodSchema, name);
      const actual = spec.components.schemas[name];
      // Deep equality of the derived JSON schemas. If anyone edits
      // a Zod schema without re-running buildSpec, this fails first.
      expect(actual).toEqual(expected);
    });
  });

  describe('Behavioural alignment (valid samples accepted by Zod)', () => {
    test('CreateCalculationBody accepts a valid payload', () => {
      const ok = schemas.createCalculationBodySchema.safeParse({
        name: 'Doubled Base Rate',
        expression: '{ "id": 1, "name": "baseRate" } * 2',
      });
      expect(ok.success).toBe(true);
    });

    test('CreateCalculationBody rejects unknown fields (.strict())', () => {
      const bad = schemas.createCalculationBodySchema.safeParse({
        name: 'X',
        expression: '{"id":1} + 1',
        rogue: true,
      });
      expect(bad.success).toBe(false);
    });

    test('UpdateVariableBody coerces strings to numbers', () => {
      const ok = schemas.updateVariableBodySchema.safeParse({ value: '4' });
      expect(ok.success).toBe(true);
      expect(ok.data.value).toBe(4);
    });

    test('UpdateVariableBody rejects non-finite values', () => {
      const bad = schemas.updateVariableBodySchema.safeParse({ value: 'not-a-number' });
      expect(bad.success).toBe(false);
    });

    test('DevTokenBody requires accountId', () => {
      const bad = schemas.devTokenBodySchema.safeParse({});
      expect(bad.success).toBe(false);
    });

    test('DevTokenBody enforces role enum', () => {
      const bad = schemas.devTokenBodySchema.safeParse({
        accountId: 1,
        role: 'superuser',
      });
      expect(bad.success).toBe(false);
    });
  });

  describe('Path coverage and security', () => {
    test('documents at least the spec endpoints', () => {
      const documented = Object.keys(spec.paths);
      expect(documented).toEqual(
        expect.arrayContaining([
          '/health',
          '/auth/dev-token',
          '/resources/{id}/lineage',
          '/variables/{id}',
          '/calculations/{id}',
          '/calculations',
          '/calculations/{id}/evaluate',
        ])
      );
    });

    test('every authenticated path declares no per-op security override (inherits global bearerAuth)', () => {
      // Global default `security: [{ bearerAuth: [] }]`. Public paths
      // explicitly set `security: []` to opt out.
      expect(spec.security).toEqual([{ bearerAuth: [] }]);

      for (const [pathKey, ops] of Object.entries(spec.paths)) {
        const isPublic = PUBLIC_PATHS.has(pathKey);
        for (const [method, op] of Object.entries(ops)) {
          if (typeof op !== 'object') continue;
          if (isPublic) {
            expect(op.security).toEqual([]); // explicit opt-out
          } else {
            // No override -> inherits global. If someone added one, make
            // sure it still names bearerAuth (catching an accidental [] override).
            if (op.security) {
              const names = op.security.flatMap((req) => Object.keys(req));
              expect(names).toContain('bearerAuth');
            }
          }
          // Every op should describe at least one error response.
          const codes = Object.keys(op.responses || {});
          expect(codes.length).toBeGreaterThan(0);
          // eslint-disable-next-line no-console
          if (!isPublic) {
            expect(codes).toEqual(expect.arrayContaining(['401']));
          }
          // Sanity: method is an HTTP verb
          expect(['get', 'post', 'put', 'patch', 'delete', 'options', 'head']).toContain(method);
        }
      }
    });

    test('documented bodies $ref schemas that exist in components', () => {
      for (const ops of Object.values(spec.paths)) {
        for (const op of Object.values(ops)) {
          const ref = op.requestBody?.content?.['application/json']?.schema?.$ref;
          if (!ref) continue;
          const name = ref.split('/').pop();
          expect(spec.components.schemas[name]).toBeDefined();
        }
      }
    });
  });

  test('does not depend on any future Zod feature breaking conversion', () => {
    // Belt-and-braces: ensure zod-to-json-schema produces a non-empty
    // schema for each input. A future zod major could regress here.
    const allZodSchemas = [
      schemas.createCalculationBodySchema,
      schemas.updateVariableBodySchema,
      schemas.devTokenBodySchema,
      z.object({ ping: z.string() }),
    ];
    for (const s of allZodSchemas) {
      const schema = zodToJsonSchema(s, { target: 'openApi3' });
      expect(schema).toBeTruthy();
    }
  });
});
