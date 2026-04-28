'use strict';

const { signToken, verifyToken } = require('../../src/utils/jwt');

describe('jwt utils', () => {
  test('signs and verifies a token round-trip', () => {
    const token = signToken({ accountId: 1, userId: 'u1', role: 'admin' });
    const decoded = verifyToken(token);
    expect(decoded.accountId).toBe(1);
    expect(decoded.role).toBe('admin');
    expect(decoded.sub).toBe('u1');
  });

  test('rejects tokens signed with another secret', () => {
    process.env.JWT_SECRET_BACKUP = process.env.JWT_SECRET;
    const token = signToken({ accountId: 1, userId: 'u1' });
    // Tamper: chop the signature.
    const tampered = token.slice(0, -2) + 'AA';
    expect(() => verifyToken(tampered)).toThrow();
  });
});
