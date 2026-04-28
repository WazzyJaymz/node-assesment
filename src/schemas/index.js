'use strict';

/**
 * Zod schemas for HTTP input validation.
 *
 * Why Zod here
 * ------------
 *   * Validation is the second line of defence after authentication —
 *     "anything from the client is hostile until proven otherwise."
 *   * Zod gives us a single declarative source of truth for the shape
 *     of every request payload. The same schema can be reused for type
 *     inference, OpenAPI generation, RAG tool schemas, etc.
 *   * Failures produce structured, predictable errors that the global
 *     error middleware can turn into a clean 400 response with
 *     per-field details.
 *
 * Defence-in-depth notes
 * ----------------------
 *   * The math expression schema only enforces *shape* (non-empty,
 *     within max length) — actual semantic validation of the JSON
 *     snippets and arithmetic AST happens in the parser/evaluator.
 *     Zod-side limits are about keeping abusive payloads out of the
 *     much heavier parser, not about defining what a valid expression
 *     is.
 *   * Numeric body fields are coerced (`z.coerce`) where it's safe —
 *     `value` for a variable is permitted as either `2.5` or `"2.5"` —
 *     because clients commonly send numeric form fields as strings.
 *     Path params, however, are strictly parsed (no negatives, no
 *     fractional, no overflow).
 */

const { z } = require('zod');

const MAX_EXPRESSION_LENGTH = 8 * 1024; // 8 KB — generous, well below max body limit
const MAX_NAME_LENGTH = 255;

/** Path param `:id` that must be a positive 32-bit integer. */
const idParamSchema = z.object({
  id: z
    .string()
    .regex(/^[1-9]\d*$/, { message: 'id must be a positive integer' })
    .transform((v) => Number(v))
    .refine((n) => Number.isInteger(n) && n > 0 && n <= 2_147_483_647, {
      message: 'id must be a positive 32-bit integer',
    }),
});

/**
 * Math expression: a non-empty string of bounded length. Deeper
 * structural checks (JSON snippets, AST whitelist) live in the parser
 * and evaluator.
 */
const expressionSchema = z
  .string()
  .min(1, { message: 'expression must not be empty' })
  .max(MAX_EXPRESSION_LENGTH, { message: `expression must be ≤ ${MAX_EXPRESSION_LENGTH} chars` });

const nameSchema = z
  .string()
  .min(1, { message: 'name must not be empty' })
  .max(MAX_NAME_LENGTH, { message: `name must be ≤ ${MAX_NAME_LENGTH} chars` });

const finiteNumberSchema = z
  .number({ invalid_type_error: 'must be a number' })
  .refine((n) => Number.isFinite(n), { message: 'must be a finite number' });

/** POST /calculations body. */
const createCalculationBodySchema = z
  .object({
    name: nameSchema,
    expression: expressionSchema,
  })
  .strict();

/** PUT /variables/:id body. */
const updateVariableBodySchema = z
  .object({
    value: z
      .union([finiteNumberSchema, z.string()])
      .transform((v) => (typeof v === 'string' ? Number(v) : v))
      .refine((n) => Number.isFinite(n), { message: 'value must be a finite number' }),
  })
  .strict();

/** POST /auth/dev-token body. */
const devTokenBodySchema = z
  .object({
    accountId: z
      .union([z.number(), z.string()])
      .transform((v) => (typeof v === 'string' ? Number(v) : v))
      .refine((n) => Number.isInteger(n) && n > 0, {
        message: 'accountId must be a positive integer',
      }),
    userId: z.string().min(1).max(255).optional(),
    role: z.enum(['admin', 'member', 'viewer']).optional(),
  })
  .strict();

module.exports = {
  idParamSchema,
  expressionSchema,
  nameSchema,
  finiteNumberSchema,
  createCalculationBodySchema,
  updateVariableBodySchema,
  devTokenBodySchema,
  MAX_EXPRESSION_LENGTH,
  MAX_NAME_LENGTH,
};
