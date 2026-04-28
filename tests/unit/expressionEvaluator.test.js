'use strict';

const {
  evaluateExpression,
  ExpressionEvalError,
} = require('../../src/services/expressionEvaluator');

describe('expressionEvaluator', () => {
  test('evaluates the spec example to 22.5', () => {
    const result = evaluateExpression(
      '{ "id": 1, "name": "variableName" } + 10 * 2',
      { 1: 2.5 }
    );
    expect(result).toBe(22.5);
  });

  test('respects operator precedence and parentheses', () => {
    expect(
      evaluateExpression('({ "id": 1 } + { "id": 2 }) * 3', { 1: 2, 2: 5 })
    ).toBe(21);
  });

  test('supports unary minus', () => {
    expect(evaluateExpression('-{ "id": 1 } + 5', { 1: 3 })).toBe(2);
  });

  test('throws on division by zero', () => {
    expect(() =>
      evaluateExpression('{ "id": 1 } / { "id": 2 }', { 1: 1, 2: 0 })
    ).toThrow(ExpressionEvalError);
  });

  test('throws when a referenced variable is missing from scope', () => {
    expect(() =>
      evaluateExpression('{ "id": 1 } + 1', {})
    ).toThrow(ExpressionEvalError);
  });

  test('refuses dangerous identifiers/functions', () => {
    expect(() =>
      evaluateExpression('{ "id": 1 } + foo(2)', { 1: 1 })
    ).toThrow(ExpressionEvalError);
    expect(() =>
      evaluateExpression('{ "id": 1 } + bar', { 1: 1 })
    ).toThrow(ExpressionEvalError);
  });

  test('refuses disallowed operators (e.g. ^)', () => {
    expect(() =>
      evaluateExpression('{ "id": 1 } ^ 2', { 1: 2 })
    ).toThrow(ExpressionEvalError);
  });

  test('refuses non-finite results', () => {
    // Construct one with division very close to zero? mathjs would
    // produce Infinity which our evaluator catches at division step.
    // Use 1/0 explicitly.
    expect(() =>
      evaluateExpression('{ "id": 1 } / 0', { 1: 1 })
    ).toThrow(ExpressionEvalError);
  });
});
