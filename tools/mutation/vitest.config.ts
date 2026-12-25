import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { defineConfig } from 'vitest/config';
import { MODULES } from './modules.ts';

// T-816: one Vitest project holding only the tests that guard the module under mutation (MUTATION_MODULE).
const name = process.env.MUTATION_MODULE ?? '';
const mod = MODULES[name];
if (!mod) throw new Error(`MUTATION_MODULE must be one of: ${Object.keys(MODULES).join(', ')}`);

const root = new URL('../..', import.meta.url).pathname;

/**
 * Stryker runs in a sandbox copy of the repo but links node_modules to the original, so a test that
 * imports a mutated file through its package name (`@autopilot/ats-core/egress`) would load the
 * original, unmutated file. Every workspace package export is aliased to the sandbox's own source.
 */
function workspaceAliases(): { find: RegExp; replacement: string }[] {
  const out: { find: RegExp; replacement: string }[] = [];
  for (const dir of readdirSync(join(root, 'packages'))) {
    let pkg: { name?: string; exports?: Record<string, string> | string };
    try {
      pkg = JSON.parse(
        readFileSync(join(root, 'packages', dir, 'package.json'), 'utf8'),
      ) as typeof pkg;
    } catch {
      continue;
    }
    if (!pkg.name || pkg.exports === undefined) continue;
    const exports = typeof pkg.exports === 'string' ? { '.': pkg.exports } : pkg.exports;
    for (const [sub, target] of Object.entries(exports)) {
      if (typeof target !== 'string' || sub.includes('*')) continue;
      const spec = sub === '.' ? pkg.name : `${pkg.name}/${sub.replace(/^\.\//, '')}`;
      out.push({
        find: new RegExp(`^${spec.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')}$`),
        replacement: join(root, 'packages', dir, target),
      });
    }
  }
  return out;
}

export default defineConfig({
  resolve: { alias: workspaceAliases() },
  test: {
    root,
    include: [...mod.tests],
    exclude: ['**/node_modules/**', '**/dist/**', '**/*.int.test.ts', '**/*.e2e.test.ts'],
    setupFiles: ['tools/test/otel-setup.ts'],
    testTimeout: 10_000,
  },
});
