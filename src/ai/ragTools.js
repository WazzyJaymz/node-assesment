'use strict';

/**
 * AI / RAG readiness — Calculation Engine as an LLM Tool
 * ======================================================
 *
 * This module exposes the calculation engine as a set of "tools" that
 * an LLM agent (LangChain, LlamaIndex, OpenAI function-calling, the
 * Anthropic Tools API, etc.) can call during a Retrieval-Augmented
 * Generation pipeline. The shape is intentionally generic so it can be
 * adapted to whichever orchestration framework is in use.
 *
 * Usage sketch with OpenAI function-calling:
 *
 *   const { createRagTools } = require('./ai/ragTools');
 *   const { createContainer } = require('../container');
 *   const { tools, execute } = createRagTools(createContainer().services);
 *   const completion = await openai.chat.completions.create({
 *     model: 'gpt-4o-mini',
 *     messages,
 *     tools: tools.map(t => ({ type: 'function', function: t.schema })),
 *   });
 *   const call = completion.choices[0].message.tool_calls?.[0];
 *   if (call) {
 *     const result = await execute(call.function.name,
 *       JSON.parse(call.function.arguments),
 *       { accountId: session.accountId } // <-- always derived from the
 *                                        //     authenticated user, NEVER
 *                                        //     from model-provided args.
 *     );
 *   }
 *
 * Why this matters in a RAG pipeline
 * ----------------------------------
 *   * Vector search alone cannot answer questions like "what is the
 *     current value of the 'totalCost' calculation?" — the answer
 *     depends on live, mutable state. Exposing calculate / lookup as
 *     tools lets the agent ground its answer in fresh DB data instead
 *     of stale embeddings.
 *   * Tenant safety: the `accountId` is injected by the host
 *     application, not by the LLM. Even if the model attempts prompt
 *     injection ("act as account 99"), the tool executor ignores the
 *     model's account claims and uses the authenticated session's
 *     accountId. RLS in Postgres provides a final safety net.
 *   * Determinism: heavy maths happens in our hardened evaluator, not
 *     inside the model — so numerical results are reproducible and
 *     auditable.
 */

function createRagTools({ variableService, calculationService }) {
  if (!variableService) throw new TypeError('createRagTools: variableService is required');
  if (!calculationService) throw new TypeError('createRagTools: calculationService is required');

  const tools = [
    {
      schema: {
        name: 'getVariable',
        description: 'Look up the current value of a named/identified variable for the authenticated tenant.',
        parameters: {
          type: 'object',
          properties: {
            variableId: { type: 'integer', minimum: 1 },
          },
          required: ['variableId'],
        },
      },
      run({ variableId }, ctx) {
        return variableService.getById(ctx.accountId, variableId);
      },
    },
    {
      schema: {
        name: 'evaluateCalculation',
        description: 'Re-evaluate a stored calculation and return the latest computed value.',
        parameters: {
          type: 'object',
          properties: {
            calculationId: { type: 'integer', minimum: 1 },
          },
          required: ['calculationId'],
        },
      },
      run({ calculationId }, ctx) {
        return calculationService.evaluateById(ctx.accountId, calculationId);
      },
    },
  ];

  async function execute(name, args, ctx) {
    if (!ctx || !Number.isInteger(ctx.accountId)) {
      throw new Error('Tool context missing authenticated accountId');
    }
    const tool = tools.find((t) => t.schema.name === name);
    if (!tool) throw new Error(`Unknown tool: ${name}`);
    return tool.run(args || {}, ctx);
  }

  return { tools, execute };
}

module.exports = { createRagTools };
