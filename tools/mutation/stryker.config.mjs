// T-816: StrykerJS config for one carrier module at a time (MUTATION_MODULE). tools/mutation/run.ts drives it.
import { MODULES } from './modules.ts';

const name = process.env.MUTATION_MODULE ?? '';
const mod = MODULES[name];
if (!mod) throw new Error(`MUTATION_MODULE must be one of: ${Object.keys(MODULES).join(', ')}`);
const out = process.env.MUTATION_OUT ?? `reports/mutation/${name}`;

export default {
  testRunner: 'vitest',
  plugins: ['@stryker-mutator/vitest-runner'],
  vitest: { configFile: 'tools/mutation/vitest.config.ts', related: false },
  mutate: [...mod.mutate, '!**/*.test.ts', '!**/*.d.ts', '!**/test-helpers.ts', '!**/__tests__/**'],
  coverageAnalysis: 'perTest',
  reporters: ['json', 'clear-text', 'progress'],
  jsonReporter: { fileName: `${out}/mutation.json` },
  clearTextReporter: {
    allowColor: false,
    logTests: false,
    reportScoreTable: true,
    reportMutants: true,
  },
  tempDirName: `.stryker-tmp/${name}`,
  cleanTempDir: 'always',
  concurrency: Number(process.env.MUTATION_CONCURRENCY ?? 4),
  timeoutMS: 10_000,
  thresholds: { high: 90, low: 80, break: null },
};
