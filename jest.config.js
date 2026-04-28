'use strict';

module.exports = {
  projects: [
    {
      displayName: 'unit',
      testEnvironment: 'node',
      testMatch: ['<rootDir>/tests/unit/**/*.test.js'],
    },
    {
      displayName: 'integration',
      testEnvironment: 'node',
      testMatch: ['<rootDir>/tests/integration/**/*.test.js'],
      globalSetup: '<rootDir>/tests/integration/setup/globalSetup.js',
      globalTeardown: '<rootDir>/tests/integration/setup/globalTeardown.js',
    },
  ],
  // Integration tests share a real Postgres; serialize and allow a
  // generous timeout for cold-start migration runs.
  maxWorkers: 1,
  testTimeout: 30000,
  verbose: true,
  clearMocks: true,
};
