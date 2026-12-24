import { defineConfig } from 'vitest/config';

/**
 * Most infra tests synthesise the whole CDK app, often inside the test body, and one synth takes a
 * few seconds on a CI runner. Vitest's 5 s default then fails a correct test on a busy runner
 * (auto-runner "is not deployed without its private attempt API URL" took 5.18 s). The bound is
 * for the slowest synth, not a retry: a test still fails on a wrong assertion at once.
 */
export default defineConfig({
  test: { testTimeout: 60_000, hookTimeout: 60_000 },
});
