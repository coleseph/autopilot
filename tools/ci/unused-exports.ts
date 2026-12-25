/**
 * T-818: the number of exports and exported types that nothing imports (knip) is recorded in
 * tools/ci/unused-exports-budget.json and may fall but never rise. With `--base REF` the budget
 * file is also compared with REF's copy, so a PR cannot raise its own budget. apps/mobile is left
 * out (knip.json): its dependencies are not installed in every job, so its count would differ.
 *
 *   pnpm ci:unused-exports                     compare with the budget
 *   pnpm ci:unused-exports --base "HEAD^1"     also compare with the base's budget (the default
 *                                              on a pull request in CI: HEAD^1 is main as merged)
 *   UNUSED_EXPORTS_WRITE=1 pnpm ci:unused-exports   rewrite the budget (refused when CI is set)
 */
import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { z } from 'zod';

export const BUDGET_FILE = 'tools/ci/unused-exports-budget.json';

const Budget = z.object({
  exports: z.number().int().nonnegative(),
  types: z.number().int().nonnegative(),
});
export type Budget = z.infer<typeof Budget>;

const Report = z.object({
  issues: z.array(
    z.object({
      file: z.string(),
      exports: z.array(z.object({ name: z.string() })).default([]),
      types: z.array(z.object({ name: z.string() })).default([]),
    }),
  ),
});

export function parseBudget(text: string): Budget {
  return Budget.parse(JSON.parse(text));
}

/** Unused exports and unused exported types in a knip JSON report. */
export function countUnused(report: unknown): Budget {
  const out: Budget = { exports: 0, types: 0 };
  for (const file of Report.parse(report).issues) {
    out.exports += file.exports.length;
    out.types += file.types.length;
  }
  return out;
}

/** A rise fails; a fall is a note to lower the budget. */
export function compareToBudget(
  counts: Budget,
  budget: Budget,
): { errors: string[]; notes: string[] } {
  const errors: string[] = [];
  const notes: string[] = [];
  for (const kind of ['exports', 'types'] as const) {
    if (counts[kind] > budget[kind])
      errors.push(
        `${counts[kind]} unused ${kind}, the budget is ${budget[kind]} (use or remove the new ones)`,
      );
    else if (counts[kind] < budget[kind])
      notes.push(
        `unused ${kind} are down to ${counts[kind]} from ${budget[kind]}; lower ${BUDGET_FILE}`,
      );
  }
  return { errors, notes };
}

/** A PR may lower the budget but never raise it. */
export function budgetRegressions(base: Budget, head: Budget): string[] {
  const out: string[] = [];
  for (const kind of ['exports', 'types'] as const)
    if (head[kind] > base[kind])
      out.push(`${BUDGET_FILE} raises ${kind} from ${base[kind]} to ${head[kind]}`);
  return out;
}

function baseBudget(ref: string): Budget | null {
  const r = spawnSync('git', ['show', `${ref}:${BUDGET_FILE}`], { encoding: 'utf8' });
  if (r.status === 0) return parseBudget(r.stdout);
  if (/exists on disk, but not in|does not exist/u.test(r.stderr)) return null;
  throw new Error(`cannot read the base budget (${ref}): ${r.stderr.trim()}`);
}

function runKnip(): unknown {
  // knip exits non-zero when it finds anything; the report on stdout is what counts.
  const r = spawnSync(
    process.execPath,
    ['node_modules/knip/bin/knip.js', '--reporter', 'json', '--include', 'exports,types'],
    { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 },
  );
  if (r.stdout.trim() === '') throw new Error(`knip produced no report: ${r.stderr.trim()}`);
  return JSON.parse(r.stdout);
}

function main(): void {
  const args = process.argv.slice(2);
  const baseAt = args.indexOf('--base');
  const onPullRequest = process.env.GITHUB_EVENT_NAME === 'pull_request';
  const baseRef = baseAt !== -1 ? args[baseAt + 1] : onPullRequest ? 'HEAD^1' : undefined;
  const counts = countUnused(runKnip());
  if (process.env.UNUSED_EXPORTS_WRITE === '1') {
    if (process.env.CI !== undefined) {
      console.error(
        'unused exports: UNUSED_EXPORTS_WRITE rewrites the budget and is refused when CI is set',
      );
      process.exit(1);
    }
    writeFileSync(BUDGET_FILE, `${JSON.stringify(counts, null, 2)}\n`);
    console.log(`wrote ${BUDGET_FILE}`);
    return;
  }
  const budget = parseBudget(readFileSync(BUDGET_FILE, 'utf8'));
  const { errors, notes } = compareToBudget(counts, budget);
  if (baseRef !== undefined) {
    const base = baseBudget(baseRef);
    if (base) errors.push(...budgetRegressions(base, budget));
  }
  for (const note of notes) console.log(`unused exports: ${note}`);
  for (const e of errors) console.error(`unused exports: ${e}`);
  console.log(`unused exports: ${counts.exports} exports and ${counts.types} types`);
  if (errors.length > 0) process.exit(1);
}

if (process.argv[1]?.endsWith('unused-exports.ts') === true) main();
