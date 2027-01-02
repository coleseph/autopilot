/**
 * The lint rules that only count (`max-lines`, `max-lines-per-function`, `complexity`), for the whole
 * repository and without type information, which is what makes `pnpm lint` slow. The merge train asks
 * before it takes one more pull request (tools/merge/stack.ts): two that each fit the budget of
 * tools/ci/lint-budget.json may not fit it together (T-887). `pnpm lint` stays the check that decides.
 */
import { readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ESLint } from 'eslint';
import { BUDGET_FILE, compareToBudget, countWarnings, parseBudget } from './lint.ts';

export const COUNTED = ['complexity', 'max-lines', 'max-lines-per-function'];

/**
 * The repository's own config with every other rule off, so that limits and exceptions stay in one place.
 * The cache goes by content, because the train checks out one tree after the other.
 */
export const sizeLinter = (cwd: string, cacheLocation?: string): ESLint =>
  new ESLint({
    cwd,
    warnIgnored: false,
    ruleFilter: ({ ruleId }) => COUNTED.includes(ruleId),
    overrideConfig: {
      languageOptions: { parserOptions: { projectService: false, project: false, program: null } },
    },
    ...(cacheLocation === undefined
      ? {}
      : { cache: true, cacheStrategy: 'content' as const, cacheLocation }),
  });

async function main(): Promise<void> {
  const linter = sizeLinter(process.cwd(), join(tmpdir(), 'lint-size-cache'));
  const counts = countWarnings(await linter.lintFiles(['.']));
  const { warnings } = parseBudget(readFileSync(BUDGET_FILE, 'utf8'));
  const budget = Object.fromEntries(COUNTED.map((r) => [r, warnings[r] ?? 0]));
  const { errors } = compareToBudget(counts, { warnings: budget });
  for (const e of errors) console.error(`lint sizes: ${e}`);
  console.log(`lint sizes: ${JSON.stringify(counts)}`);
  if (errors.length > 0) process.exitCode = 1;
}

if (process.argv[1]?.endsWith('lint-size.ts') === true) await main();
