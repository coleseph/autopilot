/**
 * Runs ESLint in one process per workspace (apps/*, packages/*), a few for the folders of tools/, and
 * one for everything else.
 * Type-aware linting of the whole monorepo in a single process outgrew a 6 GB heap; per-workspace
 * processes keep each type program small. Rules and config are unchanged (eslint.config.js), and
 * every file `eslint .` would lint is still linted exactly once. Extra arguments (such as --fix)
 * are passed through. Exits non-zero if any run fails.
 *
 * T-818: the warnings are counted per rule and compared with tools/ci/lint-budget.json. A rule's
 * count may fall but never rise, and a rule with no entry has a budget of zero. With `--base REF`
 * the budget file is also compared with REF's copy, so a PR cannot raise its own budget. The check
 * runs only when no extra ESLint arguments are given (`--fix` and a path skip it).
 */
import { spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ESLint } from 'eslint';
import { z } from 'zod';

const ROOTS = ['apps', 'packages'];
/** Every folder of tools/ has a type program of its own, and a process keeps all it has opened. */
const TOOLS_PER_RUN = 8;
const ESLINT = join('node_modules', 'eslint', 'bin', 'eslint.js');

export function lintTargets(cwd: string): string[][] {
  const inside = (root: string): string[] =>
    existsSync(join(cwd, root))
      ? readdirSync(join(cwd, root))
          .sort()
          .map((name) => `${root}/${name}`)
          .filter((dir) => statSync(join(cwd, dir)).isDirectory())
      : [];
  // One process for the whole of tools/ outgrew the 6 GB heap too, so its folders go in groups.
  const tools = inside('tools');
  const groups: string[][] = [];
  for (let i = 0; i < tools.length; i += TOOLS_PER_RUN)
    groups.push(tools.slice(i, i + TOOLS_PER_RUN));
  // `tools/*/**` and not `tools/**`: a file that lies in tools/ itself belongs to the last run.
  const ignored = [...ROOTS.map((r) => `${r}/**`), 'tools/*/**'];
  const rest = ['.', ...ignored.flatMap((p) => ['--ignore-pattern', p])];
  return [...ROOTS.flatMap(inside).map((d) => [d]), ...groups, rest];
}

const Budget = z.object({ warnings: z.record(z.string(), z.number().int().nonnegative()) });
export type Budget = z.infer<typeof Budget>;
export const BUDGET_FILE = 'tools/ci/lint-budget.json';

const Report = z.array(
  z.object({
    messages: z.array(z.object({ ruleId: z.string().nullable(), severity: z.number() })),
  }),
);

/** Warnings per rule in an ESLint JSON report. A warning with no rule (a config note) counts as `(none)`. */
export function countWarnings(report: unknown): Record<string, number> {
  const out: Record<string, number> = {};
  for (const file of Report.parse(report)) {
    for (const m of file.messages) {
      if (m.severity !== 1) continue;
      const rule = m.ruleId ?? '(none)';
      out[rule] = (out[rule] ?? 0) + 1;
    }
  }
  return out;
}

export function addCounts(
  a: Record<string, number>,
  b: Record<string, number>,
): Record<string, number> {
  const out = { ...a };
  for (const [k, v] of Object.entries(b)) out[k] = (out[k] ?? 0) + v;
  return out;
}

/** Findings for a count against a budget: a rise fails, a fall is a note to lower the budget. */
export function compareToBudget(
  counts: Record<string, number>,
  budget: Budget,
): { errors: string[]; notes: string[] } {
  const errors: string[] = [];
  const notes: string[] = [];
  for (const rule of [
    ...new Set([...Object.keys(counts), ...Object.keys(budget.warnings)]),
  ].sort()) {
    const now = counts[rule] ?? 0;
    const allowed = budget.warnings[rule] ?? 0;
    if (now > allowed)
      errors.push(`${rule}: ${now} warnings, the budget is ${allowed} (fix the new ones)`);
    else if (now < allowed)
      notes.push(`${rule}: down to ${now} from ${allowed}; lower it in ${BUDGET_FILE}`);
  }
  return { errors, notes };
}

/** A PR may lower a rule's budget but never raise it or add a rule. */
export function budgetRegressions(base: Budget, head: Budget): string[] {
  const out: string[] = [];
  for (const [rule, n] of Object.entries(head.warnings)) {
    const before = base.warnings[rule] ?? 0;
    if (n > before) out.push(`${BUDGET_FILE} raises ${rule} from ${before} to ${n}`);
  }
  return out;
}

export function parseBudget(text: string): Budget {
  return Budget.parse(JSON.parse(text));
}

function baseBudget(ref: string): Budget | null {
  const r = spawnSync('git', ['show', `${ref}:${BUDGET_FILE}`], { encoding: 'utf8' });
  if (r.status === 0) return parseBudget(r.stdout);
  if (/exists on disk, but not in|does not exist/u.test(r.stderr)) return null;
  throw new Error(`cannot read the base budget (${ref}): ${r.stderr.trim()}`);
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const baseAt = args.indexOf('--base');
  const baseRef = baseAt === -1 ? undefined : args[baseAt + 1];
  const extra = baseAt === -1 ? args : args.filter((_, i) => i !== baseAt && i !== baseAt + 1);
  const dir = mkdtempSync(join(tmpdir(), 'lint-'));
  const formatter = await new ESLint().loadFormatter('stylish');
  let counts: Record<string, number> = {};
  let failed = 0;
  let n = 0;
  try {
    for (const target of lintTargets(process.cwd())) {
      const out = join(dir, `${(n += 1)}.json`);
      const r = spawnSync(
        process.execPath,
        [
          '--max-old-space-size=6144',
          ESLINT,
          '--no-warn-ignored',
          // Some folders of tools/ hold only Python, and ESLint would call naming one an error.
          '--no-error-on-unmatched-pattern',
          ...target,
          ...extra,
          '-f',
          'json',
          '-o',
          out,
        ],
        { stdio: ['inherit', 'inherit', 'inherit'] },
      );
      if (existsSync(out)) {
        const report: unknown = JSON.parse(readFileSync(out, 'utf8'));
        const shown = await formatter.format(report as ESLint.LintResult[]);
        if (shown.trim() !== '') console.log(shown);
        counts = addCounts(counts, countWarnings(report));
      }
      if (r.status !== 0) {
        failed += 1;
        console.error(`lint failed: ${target.join(' ')}`);
      }
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  if (failed > 0) process.exit(1);
  if (extra.length > 0) return; // --fix or a path: the budget is for the whole tree
  const budget = parseBudget(readFileSync(BUDGET_FILE, 'utf8'));
  const { errors, notes } = compareToBudget(counts, budget);
  if (baseRef !== undefined) {
    const base = baseBudget(baseRef);
    if (base) errors.push(...budgetRegressions(base, budget));
  }
  if (process.env.LINT_BUDGET_WRITE === '1') {
    if (process.env.CI !== undefined) {
      console.error(
        'lint budget: LINT_BUDGET_WRITE rewrites the budget and is refused when CI is set',
      );
      process.exit(1);
    }
    writeFileSync(
      BUDGET_FILE,
      `${JSON.stringify({ warnings: Object.fromEntries(Object.entries(counts).sort()) }, null, 2)}\n`,
    );
    console.log(`wrote ${BUDGET_FILE}`);
    return;
  }
  for (const note of notes) console.log(`lint budget: ${note}`);
  for (const e of errors) console.error(`lint budget: ${e}`);
  const total = Object.values(counts).reduce((a, b) => a + b, 0);
  console.log(`lint budget: ${total} warnings in ${Object.keys(counts).length} rules`);
  if (errors.length > 0) process.exit(1);
}

if (process.argv[1]?.endsWith('lint.ts') === true) await main();
