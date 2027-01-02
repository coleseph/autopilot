import { defineConfig } from 'vitest/config';
import { EvenShards } from './tools/test/even-shards.js';

// Coverage instrumentation slows the compiler-based tests several times over (T-808).
const coverageRun = process.argv.includes('--coverage');

// apps/mobile runs on jest-expo (MD-10), never Vitest: pnpm test:mobile.
// .stryker-tmp holds T-816's mutation sandboxes (whole copies of the repo) while a run is going.
const exclude = [
  '**/node_modules/**',
  '**/dist/**',
  'tools/boundaries/fixtures/**',
  'apps/mobile/**',
  '.stryker-tmp/**',
];

export default defineConfig({
  test: {
    sequence: { sequencer: EvenShards },
    // T-808: `pnpm test:coverage` and `pnpm test:integration:coverage` write coverage-final.json per
    // project; tools/ci/coverage.ts merges them and enforces the floors in coverage-floors.json.
    coverage: {
      provider: 'v8',
      reporter: ['json'],
      include: ['apps/*/src/**/*.{ts,tsx}', 'packages/*/src/**/*.{ts,tsx}'],
      exclude: [
        '**/*.test.{ts,tsx}',
        '**/*.d.ts',
        '**/__tests__/**',
        '**/test/**',
        '**/test-support/**',
        '**/fixtures/**',
        // Benchmark scripts need a large database and run nightly, not in the unit run (T-961).
        '**/src/bench/**',
        // apps/mobile is measured by jest-expo, not Vitest, so it would read as 0% here (T-903).
        'apps/mobile/**',
      ],
    },
    projects: [
      {
        // The web app's tsconfig keeps JSX for Next; tests render it with the automatic runtime.
        oxc: { jsx: { runtime: 'automatic' } },
        test: {
          name: 'unit',
          setupFiles: ['tools/test/otel-setup.ts'],
          testTimeout: coverageRun ? 60_000 : 5_000,
          include: ['**/*.test.{ts,tsx}'],
          exclude: [
            ...exclude,
            '**/*.int.test.ts',
            '**/*.e2e.test.ts',
            'fixtures/**/test/e2e/**',
            'apps/web/e2e/**',
            '**/*.system.test.ts',
            'packages/app-client/**',
            'infra/**',
          ],
        },
      },
      {
        // The infra tests synthesise the whole CDK app, often inside a test, which takes seconds on
        // a busy runner: the same 60 s bound as infra/vitest.config.ts, which the infra job uses.
        test: {
          name: 'infra',
          setupFiles: ['tools/test/otel-setup.ts'],
          testTimeout: 60_000,
          hookTimeout: 60_000,
          include: ['infra/**/*.test.ts'],
          exclude,
        },
      },
      {
        // T-904: the shared client package must run on Hermes, which has no Node or DOM globals. Its
        // tests run with those globals trapped (packages/app-client/test/hermes-trap.ts), and the
        // same files are rerun under jest-expo by T-908.
        test: {
          name: 'app-client',
          include: ['packages/app-client/**/*.test.ts'],
          exclude,
          setupFiles: ['packages/app-client/test/hermes-trap.ts'],
        },
      },
      {
        // Browser tests for the fake ATS fixtures (T-007). They need a Playwright browser, so CI
        // runs them in the separate `fixtures-e2e` job (slow.yml). The UI gallery (T-719) renders JSX.
        oxc: { jsx: { runtime: 'automatic' } },
        test: {
          name: 'e2e',
          include: [
            'fixtures/**/test/e2e/**/*.test.ts',
            'apps/web/e2e/**/*.test.ts',
            'packages/*/src/**/*.e2e.test.ts',
            'apps/extension/e2e/**/*.e2e.test.ts',
            'apps/runner/src/**/*.e2e.test.ts',
            'tools/mobile/**/*.e2e.test.ts',
            'tools/form-census/**/*.e2e.test.ts',
            'tools/mobile-test/**/*.e2e.test.ts',
          ],
          exclude,
          // One shared production build for the web e2e files (apps/web/e2e/support).
          globalSetup: ['apps/web/e2e/support/global-setup.ts'],
          testTimeout: 60_000,
          hookTimeout: 180_000,
        },
      },
      {
        // T-728: the full-stack system test (tools/system-test), on the real processes.
        test: {
          name: 'system',
          include: ['tools/system-test/**/*.system.test.ts'],
          exclude,
          pool: 'forks',
          fileParallelism: false,
          sequence: { concurrent: false },
          testTimeout: 180_000,
          hookTimeout: 420_000,
        },
      },
      {
        // Real Postgres 16 + pgvector via DATABASE_URL (docs/design/T-003.md section 7).
        test: {
          name: 'integration',
          setupFiles: ['tools/test/otel-setup.ts'],
          include: ['**/*.int.test.ts'],
          exclude,
          pool: 'forks',
          fileParallelism: false,
          testTimeout: 60_000,
          hookTimeout: 120_000,
        },
      },
    ],
  },
});
