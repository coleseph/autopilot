import { defineConfig } from 'vitest/config';
import { workspaceAliases } from './aliases.ts';
import { MODULES } from './modules.ts';

// T-816: one Vitest project holding only the tests that guard the module under mutation (MUTATION_MODULE).
const name = process.env.MUTATION_MODULE ?? '';
const mod = MODULES[name];
if (!mod) throw new Error(`MUTATION_MODULE must be one of: ${Object.keys(MODULES).join(', ')}`);

const root = new URL('../..', import.meta.url).pathname;

export default defineConfig({
  resolve: { alias: workspaceAliases(root, mod.mutate) },
  test: {
    root,
    include: [...mod.tests],
    exclude: ['**/node_modules/**', '**/dist/**', '**/*.int.test.ts', '**/*.e2e.test.ts'],
    setupFiles: ['tools/test/otel-setup.ts'],
    testTimeout: 10_000,
  },
});
