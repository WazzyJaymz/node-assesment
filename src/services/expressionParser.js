'use strict';

/**
 * Expression parser.
 *
 * Input format (per assessment spec):
 *   <JSON snippet>{op}<arithmetic>...
 * Examples:
 *   { "id": 1, "name": "x" } + 10 * 2
 *   ({ "id": 1 } + { "id": 2 }) * 3
 *
 * A regex over braces is fragile because it would mis-handle nested
 * JSON objects, strings containing `{` or `}`, and escaped quotes. We
 * instead walk the string with a tiny state machine that tracks string
 * context and brace depth, extracts every top-level JSON object,
 * validates it (must contain a numeric `id`), and returns:
 *   - `refs`: [{ id, name? }] in encounter order
 *   - `template`: the original expression with each JSON object replaced
 *     by a deterministic placeholder symbol (`__var_<id>__`) suitable
 *     for safe arithmetic evaluation.
 *
 * Why placeholders instead of inlining the numeric value?
 *   - Cleanly handles negative values without operator-precedence
 *     surprises (e.g. `5 - -3` reads correctly, but is harder to reason
 *     about than `5 - x` with x=-3).
 *   - The math AST validator can whitelist the placeholder symbols and
 *     reject any other identifier, killing arbitrary code execution
 *     attempts.
 */

class ExpressionParseError extends Error {
  constructor(message) {
    super(message);
    this.name = 'ExpressionParseError';
  }
}

/**
 * Walk `input` and find each top-level `{...}` block, respecting JSON
 * string literals and escapes. Returns an array of {start, end, raw}.
 */
function findJsonSpans(input) {
  const spans = [];
  let i = 0;
  const n = input.length;

  while (i < n) {
    const ch = input[i];
    if (ch === '{') {
      const start = i;
      let depth = 0;
      let inString = false;
      let escape = false;
      while (i < n) {
        const c = input[i];
        if (inString) {
          if (escape) {
            escape = false;
          } else if (c === '\\') {
            escape = true;
          } else if (c === '"') {
            inString = false;
          }
        } else {
          if (c === '"') inString = true;
          else if (c === '{') depth++;
          else if (c === '}') {
            depth--;
            if (depth === 0) {
              spans.push({ start, end: i + 1, raw: input.slice(start, i + 1) });
              i++;
              break;
            }
          }
        }
        i++;
      }
      if (depth !== 0) {
        throw new ExpressionParseError('Unbalanced braces in expression');
      }
    } else {
      i++;
    }
  }
  return spans;
}

function parseSnippet(raw) {
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (_e) {
    throw new ExpressionParseError(`Invalid JSON snippet: ${raw}`);
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new ExpressionParseError(`JSON snippet must be an object: ${raw}`);
  }
  if (!Number.isInteger(parsed.id) || parsed.id <= 0) {
    throw new ExpressionParseError(
      `JSON snippet must contain a positive integer "id": ${raw}`
    );
  }
  return { id: parsed.id, name: typeof parsed.name === 'string' ? parsed.name : undefined };
}

function placeholderFor(id) {
  return `__var_${id}__`;
}

/**
 * Parse an expression and return both the variable references and a
 * sanitised arithmetic template.
 *
 * @param {string} expression
 * @returns {{ refs: {id:number,name?:string}[], template: string, placeholders: string[] }}
 */
function parseExpression(expression) {
  if (typeof expression !== 'string') {
    throw new ExpressionParseError('Expression must be a string');
  }
  if (expression.trim() === '') {
    throw new ExpressionParseError('Expression must not be empty');
  }

  const spans = findJsonSpans(expression);
  if (spans.length === 0) {
    throw new ExpressionParseError(
      'Expression must contain at least one JSON variable reference'
    );
  }

  const refs = [];
  const seen = new Set();
  const placeholders = new Set();

  // Build template by replacing each span (right-to-left to preserve indices).
  let template = expression;
  for (let k = spans.length - 1; k >= 0; k--) {
    const span = spans[k];
    const ref = parseSnippet(span.raw);
    refs.unshift(ref); // preserve encounter order
    if (!seen.has(ref.id)) {
      seen.add(ref.id);
    }
    const ph = placeholderFor(ref.id);
    placeholders.add(ph);
    template = template.slice(0, span.start) + ph + template.slice(span.end);
  }

  // De-duplicate refs by id, preserving first occurrence.
  const dedupRefs = [];
  const idsAdded = new Set();
  for (const r of refs) {
    if (idsAdded.has(r.id)) continue;
    idsAdded.add(r.id);
    dedupRefs.push(r);
  }

  return {
    refs: dedupRefs,
    template,
    placeholders: [...placeholders],
  };
}

/**
 * Convenience helper used by the seed script and the recalculator: just
 * the variable references from an expression.
 */
function extractVariableRefs(expression) {
  return parseExpression(expression).refs;
}

module.exports = {
  parseExpression,
  extractVariableRefs,
  placeholderFor,
  ExpressionParseError,
};
