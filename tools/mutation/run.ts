// T-816: mutation testing on the invariant carriers (F-41). Runs StrykerJS (Vitest runner) on each module in
// modules.mjs and enforces two rules:
//   1. the module's mutation score is at least its floor in floors.json (a floor only rises: --record raises it);
//   2. every mutant that survives is listed in survivors.json with a reason, and nothing listed there is stale.
//
//   tsx tools/mutation/run.ts [module ...]          every module, or the ones named
//   tsx tools/mutation/run.ts --changed origin/main only modules whose source or guarding tests changed
//   tsx tools/mutation/run.ts --check-only          re-check the last reports without running Stryker
//   tsx tools/mutation/run.ts --record              raise floors to the measured scores (never lowers)
//   tsx tools/mutation/run.ts --changed <base> --list   print the selected modules as a JSON array (CI matrix)
//   tsx tools/mutation/run.ts --ratchet <base>      fail if floors.json or survivors.json loosened since <base>
//
// The ratchet (watchdog review of #591): a PR may not lower or drop a floor, and may not add a survivor
// unless the module's own source changed. MUTATION_FLOOR_OVERRIDE=1, set in CI from the live
// `mutation-floor-override` PR label, lets a reviewed PR do either.
//
// Reports land in reports/mutation/<module>/mutation.json. GITHUB_STEP_SUMMARY receives the table.
import { execFileSync, spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import { MODULES } from './modules.ts';

const ROOT = resolve(fileURLToPath(new URL('../..', import.meta.url)));
const HERE = join(ROOT, 'tools/mutation');

export const Floors = z.record(z.string(), z.number().min(0).max(100));
const Survivor = z.strictObject({
  file: z.string(),
  mutator: z.string(),
  original: z.string(),
  replacement: z.string(),
  reason: z.string().min(20),
});
export const Survivors = z.record(z.string(), z.array(Survivor));
export type SurvivorEntry = z.infer<typeof Survivor>;

const Mutant = z
  .object({
    mutatorName: z.string(),
    replacement: z.string().optional(),
    status: z.string(),
    location: z.object({
      start: z.object({ line: z.number(), column: z.number() }),
      end: z.object({ line: z.number(), column: z.number() }),
    }),
  })
  .loose();
export const Report = z
  .object({
    files: z.record(z.string(), z.object({ source: z.string(), mutants: z.array(Mutant) }).loose()),
  })
  .loose();
export type MutationReport = z.infer<typeof Report>;

const DETECTED = new Set(['Killed', 'Timeout']);
const UNDETECTED = new Set(['Survived', 'NoCoverage']);

/** Stryker's mutation score: detected / (detected + undetected); errors and ignored mutants don't count. */
export function score(report: MutationReport): {
  score: number;
  detected: number;
  undetected: number;
} {
  let detected = 0;
  let undetected = 0;
  for (const f of Object.values(report.files))
    for (const m of f.mutants) {
      if (DETECTED.has(m.status)) detected++;
      else if (UNDETECTED.has(m.status)) undetected++;
    }
  const total = detected + undetected;
  return {
    score: total === 0 ? 100 : Math.floor((10_000 * detected) / total) / 100,
    detected,
    undetected,
  };
}

/** The source text a mutant replaced, from the report's copy of the file. */
function originalText(source: string, m: z.infer<typeof Mutant>): string {
  const lines = source.split('\n');
  const line = (n: number): string => lines[n - 1] ?? '';
  const { start, end } = m.location;
  if (start.line === end.line) return line(start.line).slice(start.column - 1, end.column - 1);
  const out = [line(start.line).slice(start.column - 1)];
  for (let l = start.line + 1; l < end.line; l++) out.push(line(l));
  out.push(line(end.line).slice(0, end.column - 1));
  return out.join('\n');
}

const squash = (s: string) => s.replace(/\s+/g, ' ').trim();
const keyOf = (e: Omit<SurvivorEntry, 'reason'>) =>
  [e.file, e.mutator, squash(e.original), squash(e.replacement)].join(' | ');

export interface Undetected extends Omit<SurvivorEntry, 'reason'> {
  readonly line: number;
}

export function undetected(report: MutationReport): Undetected[] {
  const out: Undetected[] = [];
  for (const [file, f] of Object.entries(report.files)) {
    const rel = file.startsWith(ROOT) ? file.slice(ROOT.length + 1) : file;
    for (const m of f.mutants)
      if (UNDETECTED.has(m.status))
        out.push({
          file: rel,
          mutator: m.mutatorName,
          original: originalText(f.source, m),
          replacement: m.replacement ?? '',
          line: m.location.start.line,
        });
  }
  return out;
}

/** Problems for one module: unexplained survivors, stale explanations and a score under the floor. */
export function check(
  module: string,
  report: MutationReport,
  floor: number | undefined,
  listed: readonly SurvivorEntry[],
): { problems: string[]; score: number } {
  const s = score(report);
  const problems: string[] = [];
  if (floor === undefined) problems.push(`${module}: no floor in tools/mutation/floors.json`);
  else if (s.score < floor)
    problems.push(`${module}: mutation score ${s.score}% is under its floor ${floor}%`);
  const known = new Set(listed.map(keyOf));
  const seen = new Set<string>();
  for (const u of undetected(report)) {
    const k = keyOf(u);
    seen.add(k);
    if (!known.has(k))
      problems.push(
        `${module}: survivor ${u.file}:${u.line} ${u.mutator} \`${squash(u.original)}\` -> \`${squash(u.replacement)}\` needs a killing test or a reason in survivors.json`,
      );
  }
  for (const e of listed)
    if (!seen.has(keyOf(e)))
      problems.push(
        `${module}: survivors.json lists ${e.file} ${e.mutator} \`${squash(e.original)}\`, which no longer survives (remove it)`,
      );
  return { problems, score: s.score };
}

/**
 * Modules whose mutated source or guarding tests match a changed path. A change to the tooling itself
 * (config, floors, survivors) selects every module, so a looser config or an edited survivor list is
 * measured before it merges. Dependency bumps are left to the nightly run.
 */
export function changedModules(paths: readonly string[], modules = MODULES): string[] {
  if (paths.some((p) => p.startsWith('tools/mutation/'))) return Object.keys(modules);
  const hit = (globs: readonly string[]) => paths.some((p) => matchesAny(globs, p));
  return Object.entries(modules)
    .filter(([, m]) => hit(m.mutate) || hit(m.tests))
    .map(([name]) => name);
}

/** Whether a path is in a glob list; a `!` glob takes paths out again. */
function matchesAny(globs: readonly string[], path: string): boolean {
  const excluded = globs.some((g) => g.startsWith('!') && globToRegExp(g.slice(1)).test(path));
  return !excluded && globs.some((g) => !g.startsWith('!') && globToRegExp(g).test(path));
}

export function globToRegExp(glob: string): RegExp {
  let re = '';
  for (let i = 0; i < glob.length; i++) {
    const c = glob.charAt(i);
    if (c === '*' && glob[i + 1] === '*') {
      re += glob[i + 2] === '/' ? '(?:.*/)?' : '.*';
      i += glob[i + 2] === '/' ? 2 : 1;
    } else if (c === '*') re += '[^/]*';
    else re += /[.+?^${}()|[\]\\]/.test(c) ? `\\${c}` : c;
  }
  return new RegExp(`^${re}$`);
}

export const OVERRIDE_LABEL = 'mutation-floor-override';

export interface Recorded {
  readonly floors: z.infer<typeof Floors>;
  readonly survivors: z.infer<typeof Survivors>;
}

/** True when a changed path is part of what the module mutates (its source, not its tests). */
function sourceChanged(module: string, paths: readonly string[], modules = MODULES): boolean {
  const m = modules[module];
  if (!m) return false;
  return paths.some(
    (p) => matchesAny(m.mutate, p) && !matchesAny(m.tests, p) && !p.endsWith('.test.ts'),
  );
}

/**
 * The floors only ratchet up. Against the recorded files at the PR's base: a lowered or removed floor
 * fails, and so does a survivor entry added to a module whose mutated source did not change, since a
 * new survivor is only legitimate when the code changed. The override label waives both.
 */
export function checkRatchet(
  base: Recorded | null,
  head: Recorded,
  changedPaths: readonly string[],
  override: boolean,
  modules = MODULES,
): string[] {
  if (!base || override) return [];
  const errors: string[] = [];
  const label = `(needs the ${OVERRIDE_LABEL} label)`;
  for (const [module, b] of Object.entries(base.floors)) {
    const h = head.floors[module];
    if (h === undefined) errors.push(`${module}: floor removed ${label}`);
    else if (h < b) errors.push(`${module}: floor lowered ${b}% -> ${h}% ${label}`);
  }
  for (const [module, entries] of Object.entries(head.survivors)) {
    if (sourceChanged(module, changedPaths, modules)) continue;
    const before = new Set((base.survivors[module] ?? []).map(keyOf));
    for (const e of entries)
      if (!before.has(keyOf(e)))
        errors.push(
          `${module}: survivors.json adds ${e.file} ${e.mutator} \`${squash(e.original)}\` -> \`${squash(e.replacement)}\`, but none of the module's source (${(modules[module]?.mutate ?? []).join(', ')}) changed. A new survivor is only legitimate when the code changed: write a killing test instead ${label}`,
        );
  }
  return errors;
}

const VALUE_FLAGS = ['--changed', '--ratchet'];

/** Module names and flag values from the command line; a flag's value is not a module name. */
export function parseArgs(argv: readonly string[]): {
  base: string | undefined;
  ratchet: string | undefined;
  named: string[];
} {
  const valueAt = (flag: string) => {
    const i = argv.indexOf(flag);
    return i >= 0 ? i + 1 : -1;
  };
  const values = new Set(VALUE_FLAGS.map(valueAt).filter((i) => i >= 0));
  const at = (flag: string) => {
    const i = valueAt(flag);
    return i >= 0 ? argv[i] : undefined;
  };
  const named = argv.filter((a, i) => !a.startsWith('--') && !values.has(i));
  return { base: at('--changed'), ratchet: at('--ratchet'), named };
}

function git(args: string[]): string {
  return execFileSync('git', args, { cwd: ROOT, encoding: 'utf8' });
}

/** floors.json and survivors.json as recorded at a commit, or null where the tooling did not exist yet. */
function recordedAt(rev: string): Recorded | null {
  const show = (f: string) => {
    const r = spawnSync('git', ['show', `${rev}:tools/mutation/${f}`], {
      cwd: ROOT,
      encoding: 'utf8',
    });
    return r.status === 0 ? r.stdout : null;
  };
  const floors = show('floors.json');
  const survivors = show('survivors.json');
  if (floors === null || survivors === null) return null;
  return {
    floors: Floors.parse(JSON.parse(floors)),
    survivors: Survivors.parse(JSON.parse(survivors)),
  };
}

function ratchet(baseRef: string): number {
  const mergeBase = git(['merge-base', baseRef, 'HEAD']).trim();
  const head: Recorded = {
    floors: Floors.parse(JSON.parse(readFileSync(join(HERE, 'floors.json'), 'utf8'))),
    survivors: Survivors.parse(JSON.parse(readFileSync(join(HERE, 'survivors.json'), 'utf8'))),
  };
  const changed = git(['diff', '--name-only', `${mergeBase}...HEAD`])
    .split('\n')
    .filter(Boolean);
  const override = process.env.MUTATION_FLOOR_OVERRIDE === '1';
  const errors = checkRatchet(recordedAt(mergeBase), head, changed, override);
  if (override) console.log(`mutation ratchet: waived by the ${OVERRIDE_LABEL} label`);
  for (const e of errors) console.error(`FAIL ${e}`);
  if (errors.length === 0)
    console.log('mutation ratchet: no floor lowered, no unexplained new survivor');
  return errors.length === 0 ? 0 : 1;
}

/** Runs Stryker for one module (unless checkOnly) and reads its report; a failure is pushed to problems. */
function measure(module: string, checkOnly: boolean, problems: string[]): MutationReport | null {
  const out = join(ROOT, 'reports/mutation', module);
  if (!checkOnly) {
    const r = spawnSync('npx', ['stryker', 'run', 'tools/mutation/stryker.config.mjs'], {
      cwd: ROOT,
      stdio: 'inherit',
      env: { ...process.env, MUTATION_MODULE: module, MUTATION_OUT: out },
    });
    if (r.status !== 0) {
      problems.push(`${module}: stryker exited ${String(r.status)}`);
      return null;
    }
  }
  const path = join(out, 'mutation.json');
  if (!existsSync(path)) {
    problems.push(`${module}: no report at ${path}`);
    return null;
  }
  return Report.parse(JSON.parse(readFileSync(path, 'utf8')));
}

function main(argv: string[]): number {
  const { base, ratchet: ratchetBase, named } = parseArgs(argv);
  if (ratchetBase) return ratchet(ratchetBase);
  for (const n of named) if (!(n in MODULES)) throw new Error(`unknown module ${n}`);
  let selected = named.length > 0 ? named : Object.keys(MODULES);
  if (base) {
    const diff = git(['diff', '--name-only', `${base}...HEAD`]);
    selected = changedModules(diff.split('\n').filter(Boolean)).filter((m) => selected.includes(m));
  }
  if (argv.includes('--list')) {
    console.log(JSON.stringify(selected));
    return 0;
  }
  if (base) {
    if (selected.length === 0) {
      console.log('mutation: no carrier module changed');
      return 0;
    }
  }
  const floors = Floors.parse(JSON.parse(readFileSync(join(HERE, 'floors.json'), 'utf8')));
  const survivors = Survivors.parse(JSON.parse(readFileSync(join(HERE, 'survivors.json'), 'utf8')));
  const rows: string[] = [];
  const problems: string[] = [];
  for (const module of selected) {
    const report = measure(module, argv.includes('--check-only'), problems);
    if (report === null) continue;
    const res = check(module, report, floors[module], survivors[module] ?? []);
    problems.push(...res.problems);
    rows.push(
      `| ${module} | ${res.score}% | ${String(floors[module] ?? 'none')}% | ${(survivors[module] ?? []).length} |`,
    );
    if (argv.includes('--record') && res.score > (floors[module] ?? 0)) floors[module] = res.score;
  }
  if (argv.includes('--record'))
    writeFileSync(
      join(HERE, 'floors.json'),
      JSON.stringify(floors, Object.keys(floors).sort(), 2) + '\n',
    );
  const table = [
    '| Module | Score | Floor | Explained survivors |',
    '|---|---|---|---|',
    ...rows,
  ].join('\n');
  console.log(table);
  if (process.env.GITHUB_STEP_SUMMARY)
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, `## Mutation testing (T-816)\n\n${table}\n`);
  for (const p of problems) console.error(`FAIL ${p}`);
  return problems.length === 0 ? 0 : 1;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exit(main(process.argv.slice(2)));
}
