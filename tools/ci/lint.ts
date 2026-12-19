/**
 * Runs ESLint in one process per workspace (apps/*, packages/*) plus one for everything else.
 * Type-aware linting of the whole monorepo in a single process outgrew a 6 GB heap; per-workspace
 * processes keep each type program small. Rules and config are unchanged (eslint.config.js), and
 * every file `eslint .` would lint is still linted exactly once. Extra arguments (such as --fix)
 * are passed through. Exits non-zero if any run fails.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

const ROOTS = ['apps', 'packages'];
const ESLINT = join('node_modules', 'eslint', 'bin', 'eslint.js');

export function lintTargets(cwd: string): string[][] {
  const dirs: string[] = [];
  for (const root of ROOTS) {
    if (!existsSync(join(cwd, root))) continue;
    for (const name of readdirSync(join(cwd, root)).sort()) {
      if (statSync(join(cwd, root, name)).isDirectory()) dirs.push(`${root}/${name}`);
    }
  }
  const rest = ['.', ...ROOTS.flatMap((r) => ['--ignore-pattern', `${r}/**`])];
  return [...dirs.map((d) => [d]), rest];
}

function main(): void {
  const extra = process.argv.slice(2);
  let failed = 0;
  for (const target of lintTargets(process.cwd())) {
    const r = spawnSync(
      process.execPath,
      ['--max-old-space-size=6144', ESLINT, '--no-warn-ignored', ...target, ...extra],
      { stdio: 'inherit' },
    );
    if (r.status !== 0) {
      failed += 1;
      console.error(`lint failed: ${target[0] ?? ''}`);
    }
  }
  if (failed > 0) process.exit(1);
}

if (process.argv[1]?.endsWith('lint.ts') === true) main();
