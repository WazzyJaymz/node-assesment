'use strict';

const {
  parseExpression,
  extractVariableRefs,
  ExpressionParseError,
} = require('../../src/services/expressionParser');

describe('expressionParser', () => {
  test('parses a single variable reference', () => {
    const { refs, template, placeholders } = parseExpression(
      '{ "id": 1, "name": "x" } + 10 * 2'
    );
    expect(refs).toEqual([{ id: 1, name: 'x' }]);
    expect(template.replace(/\s+/g, '')).toBe('__var_1__+10*2');
    expect(placeholders).toEqual(['__var_1__']);
  });

  test('parses multiple references and de-duplicates by id', () => {
    const { refs, template } = parseExpression(
      '{ "id": 1 } * { "id": 2 } + { "id": 1 }'
    );
    expect(refs.map((r) => r.id).sort()).toEqual([1, 2]);
    expect(template.replace(/\s+/g, '')).toBe('__var_1__*__var_2__+__var_1__');
  });

  test('handles nested braces inside JSON values gracefully', () => {
    const { refs } = parseExpression(
      '{ "id": 7, "name": "weird {value}", "meta": { "k": "v" } } + 1'
    );
    expect(refs).toEqual([{ id: 7, name: 'weird {value}' }]);
  });

  test('rejects expression without any JSON snippet', () => {
    expect(() => parseExpression('1 + 2')).toThrow(ExpressionParseError);
  });

  test('rejects unbalanced braces', () => {
    expect(() => parseExpression('{ "id": 1 + 2')).toThrow(ExpressionParseError);
  });

  test('rejects JSON snippet without a positive integer id', () => {
    expect(() => parseExpression('{ "name": "x" } + 1')).toThrow(ExpressionParseError);
    expect(() => parseExpression('{ "id": 0 } + 1')).toThrow(ExpressionParseError);
    expect(() => parseExpression('{ "id": "a" } + 1')).toThrow(ExpressionParseError);
  });

  test('rejects non-string and empty input', () => {
    expect(() => parseExpression('')).toThrow(ExpressionParseError);
    expect(() => parseExpression(null)).toThrow(ExpressionParseError);
  });

  test('extractVariableRefs is a thin wrapper', () => {
    expect(extractVariableRefs('{ "id": 5 } + 1')).toEqual([{ id: 5 }]);
  });
});
