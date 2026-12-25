/** jest-expo for apps/mobile only (MD-10); Vitest runs everywhere else. */
module.exports = {
  preset: 'jest-expo',
  // T-908: every test runs behind the loopback-only egress guard.
  setupFilesAfterEnv: ['<rootDir>/src/testing/egress-setup.ts'],
  testMatch: ['<rootDir>/src/**/*.test.ts', '<rootDir>/src/**/*.test.tsx'],
  // Workspace packages use NodeNext `.js` specifiers for their TypeScript sources (T-910).
  moduleNameMapper: { '^(\\.{1,2}/.*)\\.js$': '$1' },
};
