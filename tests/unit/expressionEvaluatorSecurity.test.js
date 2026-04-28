'use strict';

/**
 * Math-security regression tests.
 *
 * These tests are explicit guards against the two ways an arithmetic
 * evaluator typically gets owned:
 *
 *   1. Using `eval()` or `new Function()` on user input.
 *   2. Calling `mathjs.evaluate()` (which can resolve symbols at the
 *      global scope and call functions).
 *
 * Our evaluator builds an AST with `mathjs.parse`, walks it with a
 * strict whitelist (`ConstantNode`, `OperatorNode` for `+ - asterisk
 * slash`, `ParenthesisNode`, whitelisted `SymbolNode`), and runs a
 * hand-rolled interpreter. There is no path to host code execution.
 * These tests prove that and will fail loudly if anyone ever
 * introduces one.
 */

const fs = require('node:fs');
const path = require('node:path');

const { evaluateExpression, ExpressionEvalError } = require('../../src/services/expressionEvaluator');

describe('expressionEvaluator security', () => {
  const rawSource = fs.readFileSync(
    path.resolve(__dirname, '../../src/services/expressionEvaluator.js'),
    'utf8'
  );

  // Strip block comments and line comments so the regexes below only
  // hit real code, not commentary referring to the dangerous patterns.
  const evaluatorCode = rawSource
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:])\/\/.*$/gm, '$1');

  test('code contains no direct uses of eval() or new Function()', () => {
    expect(/\beval\s*\(/.test(evaluatorCode)).toBe(false);
    expect(/\bnew\s+Function\s*\(/.test(evaluatorCode)).toBe(false);
  });

  test('code does not invoke mathjs node.evaluate(); only walks the AST manually', () => {
    // A future regression here would be a call like `ast.evaluate(scope)`
    // or `node.evaluate(scope)`. Match `<identifier>.evaluate(` to
    // catch those without flagging our own `evaluateNode` /
    // `evaluateExpression` helpers (which start with `evaluate`, not
    // `.evaluate`).
    expect(/[a-zA-Z_$][\w$]*\.evaluate\s*\(/.test(evaluatorCode)).toBe(false);
  });

  test('refuses to evaluate expressions containing host-globals', () => {
    expect(() => evaluateExpression('{ "id": 1 } + process', { 1: 1 }))
      .toThrow(ExpressionEvalError);
    expect(() => evaluateExpression('{ "id": 1 } + global', { 1: 1 }))
      .toThrow(ExpressionEvalError);
    expect(() => evaluateExpression('{ "id": 1 } + require("fs")', { 1: 1 }))
      .toThrow(ExpressionEvalError);
  });

  test('refuses function-call AST nodes (e.g. exit(), bin2dec())', () => {
    // FunctionNode survives mathjs.parse but is not on our AST whitelist.
    expect(() => evaluateExpression('{ "id": 1 } + exit(0)', { 1: 1 }))
      .toThrow(ExpressionEvalError);
    expect(() => evaluateExpression('{ "id": 1 } + bin2dec("0010")', { 1: 1 }))
      .toThrow(ExpressionEvalError);
  });

  test('expressions without a JSON snippet are rejected by the parser, never reaching the evaluator', () => {
    // Even a malicious expression that *would* be dangerous if executed
    // is killed by the parser because the spec mandates JSON-bracketed
    // variable references. We only assert that it throws — the exact
    // class doesn't matter, only that it does not return a value.
    expect(() => evaluateExpression('constructor("return process")()', {})).toThrow();
    expect(() => evaluateExpression('require("fs").readFileSync("/etc/passwd")', {})).toThrow();
  });

  test('refuses operators outside + - * / (no power, no modulo)', () => {
    expect(() => evaluateExpression('{ "id": 1 } ^ 2', { 1: 2 })).toThrow(ExpressionEvalError);
    expect(() => evaluateExpression('{ "id": 1 } % 2', { 1: 2 })).toThrow(ExpressionEvalError);
  });

  test('the expression that triggers the spec example is still computed correctly', () => {
    // Sanity check that hardening didn't break the happy path.
    const result = evaluateExpression('{ "id": 1, "name": "x" } + 10 * 2', { 1: 2.5 });
    expect(result).toBe(22.5);
  });
});
