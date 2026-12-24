/** jest-expo for apps/mobile only (MD-10); Vitest runs everywhere else. */
module.exports = {
  preset: 'jest-expo',
  testMatch: ['<rootDir>/src/**/*.test.ts', '<rootDir>/src/**/*.test.tsx'],
};
