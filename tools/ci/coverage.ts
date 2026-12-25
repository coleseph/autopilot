// T-808: merged unit + integration coverage, a per-package floor that can only rise, 90/80 for the
// invariant carriers, and 80% of changed lines covered. Inputs are the `coverage-final.json` files
// vitest writes per project (coverage/unit, coverage/integration), one artifact per CI shard (T-814).
//
//   tsx tools/ci/coverage.ts [--dir coverage] [--base origin/main]
//
// Environment: COVERAGE_FLOOR_OVERRIDE=1 (set from the `coverage-floor-override` PR label) lets a
// PR lower a floor; GITHUB_STEP_SUMMARY receives the table.
import { execFileSync } from 'node:child_process';
import { appendFileSync, existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';

export const CARRIER_LINES = 90;
export const CARRIER_BRANCHES = 80;
export const CHANGED_LINES_MIN = 80;

const Pos = z.object({ line: z.number().optional(), column: z.number().nullable().optional() });
// v8 reports some branch arms as `{}`, with no position; those carry no line to attribute.
const Loc = z.object({ start: Pos.optional(), end: Pos.optional() });
const FileCov = z.object({
  path: z.string().optional(),
  statementMap: z.record(z.string(), Loc),
  s: z.record(z.string(), z.number()),
  branchMap: z.record(z.string(), z.object({ locations: z.array(Loc) }).loose()),
  b: z.record(z.string(), z.array(z.number())),
});
const CoverageFinal = z.record(z.string(), FileCov);

const Floor = z.object({ lines: z.number().min(0).max(100), branches: z.number().min(0).max(100) });
export const FloorsFile = z.object({
  packages: z.record(z.string(), Floor),
  carriers: z.array(z.string()),
  carrierExceptions: z.array(
    z.object({
      path: z.string(),
      until: z.string().regex(/^\d{4}-\d{2}-\d{2}$/u),
      reason: z.string().min(1),
    }),
  ),
});
export type Floors = z.infer<typeof FloorsFile>;

/** Per source file: which lines are coverable and which ran, and which branch arms ran. */
export interface FileCoverage {
  /** line -> covered by at least one statement. */
  readonly lines: Map<number, boolean>;
  /** branch arm key -> taken. */
  readonly branches: Map<string, boolean>;
}
export type Merged = Map<string, FileCoverage>;

export function parseCoverage(json: unknown, root: string): Merged {
  const parsed = CoverageFinal.parse(json);
  const out: Merged = new Map();
  for (const [abs, f] of Object.entries(parsed)) {
    const rel = relative(root, abs).split('\\').join('/');
    if (rel.startsWith('..')) continue;
    const lines = new Map<number, boolean>();
    for (const [id, loc] of Object.entries(f.statementMap)) {
      if (loc.start?.line === undefined) continue;
      const hit = (f.s[id] ?? 0) > 0;
      lines.set(loc.start.line, (lines.get(loc.start.line) ?? false) || hit);
    }
    const branches = new Map<string, boolean>();
    for (const [id, br] of Object.entries(f.branchMap)) {
      br.locations.forEach((loc, i) => {
        if (loc.start?.line === undefined) return;
        const key = `${loc.start.line}:${loc.start.column ?? 0}:${i}:${br.locations.length}`;
        const hit = (f.b[id]?.[i] ?? 0) > 0;
        branches.set(key, (branches.get(key) ?? false) || hit);
      });
    }
    out.set(rel, { lines, branches });
  }
  return out;
}

/** Union of runs: a line or branch arm is covered when any run covered it. */
export function mergeCoverage(runs: readonly Merged[]): Merged {
  const out: Merged = new Map();
  for (const run of runs) {
    for (const [file, cov] of run) {
      const cur: FileCoverage = out.get(file) ?? {
        lines: new Map<number, boolean>(),
        branches: new Map<string, boolean>(),
      };
      for (const [k, v] of cov.lines) cur.lines.set(k, (cur.lines.get(k) ?? false) || v);
      for (const [k, v] of cov.branches) cur.branches.set(k, (cur.branches.get(k) ?? false) || v);
      out.set(file, cur);
    }
  }
  return out;
}

export interface Tally {
  lines: number;
  linesCovered: number;
  branches: number;
  branchesCovered: number;
}
const empty = (): Tally => ({ lines: 0, linesCovered: 0, branches: 0, branchesCovered: 0 });

export function tally(files: Merged, include: (file: string) => boolean): Tally {
  const t = empty();
  for (const [file, cov] of files) {
    if (!include(file)) continue;
    for (const v of cov.lines.values()) {
      t.lines += 1;
      if (v) t.linesCovered += 1;
    }
    for (const v of cov.branches.values()) {
      t.branches += 1;
      if (v) t.branchesCovered += 1;
    }
  }
  return t;
}

/** Percentage rounded down to one decimal; an empty denominator counts as fully covered. */
export const pct = (covered: number, total: number): number =>
  total === 0 ? 100 : Math.floor((covered / total) * 1000) / 10;

/** The package a source file belongs to: `apps/<name>` or `packages/<name>`. */
export function packageOf(file: string): string | null {
  const m = /^((?:apps|packages)\/[^/]+)\/src\//u.exec(file);
  return m?.[1] ?? null;
}

export function packageTallies(files: Merged): Map<string, Tally> {
  const names = new Set<string>();
  for (const f of files.keys()) {
    const p = packageOf(f);
    if (p) names.add(p);
  }
  return new Map([...names].sort().map((p) => [p, tally(files, (f) => packageOf(f) === p)]));
}

const underPath = (file: string, path: string): boolean =>
  file === path || file.startsWith(`${path}/`);

/** Floors are whole percentages: the measured value rounded down. */
export const floorOf = (t: Tally): { lines: number; branches: number } => ({
  lines: Math.floor(pct(t.linesCovered, t.lines)),
  branches: Math.floor(pct(t.branchesCovered, t.branches)),
});

export function checkFloors(files: Merged, floors: Floors): string[] {
  const errors: string[] = [];
  const tallies = packageTallies(files);
  for (const [pkg, t] of tallies) {
    const floor = floors.packages[pkg];
    if (!floor) {
      errors.push(
        `${pkg}: no floor in tools/ci/coverage-floors.json (add one at its measured value)`,
      );
      continue;
    }
    const lines = pct(t.linesCovered, t.lines);
    const branches = pct(t.branchesCovered, t.branches);
    if (lines < floor.lines)
      errors.push(`${pkg}: lines ${lines}% is below the floor ${floor.lines}%`);
    if (branches < floor.branches) {
      errors.push(`${pkg}: branches ${branches}% is below the floor ${floor.branches}%`);
    }
  }
  return errors;
}

export function checkCarriers(files: Merged, floors: Floors, today: string): string[] {
  const errors: string[] = [];
  for (const path of floors.carriers) {
    const t = tally(files, (f) => underPath(f, path));
    if (t.lines === 0) {
      errors.push(`${path}: carrier has no measured source (fix the path in coverage-floors.json)`);
      continue;
    }
    const lines = pct(t.linesCovered, t.lines);
    const branches = pct(t.branchesCovered, t.branches);
    if (lines >= CARRIER_LINES && branches >= CARRIER_BRANCHES) continue;
    const ex = floors.carrierExceptions.find((e) => e.path === path);
    if (!ex) {
      errors.push(
        `${path}: invariant carrier at ${lines}% lines / ${branches}% branches, needs ${CARRIER_LINES}/${CARRIER_BRANCHES} or a dated exception`,
      );
    } else if (ex.until < today) {
      errors.push(`${path}: the coverage exception expired on ${ex.until}`);
    }
  }
  for (const ex of floors.carrierExceptions) {
    if (!floors.carriers.includes(ex.path)) {
      errors.push(`${ex.path}: exception for a path that is not a listed carrier`);
    }
  }
  return errors;
}

/** A PR may raise a floor and never lower one, nor drop a package, unless it is labelled. */
export function checkRatchet(base: Floors | null, head: Floors, override: boolean): string[] {
  if (!base || override) return [];
  const errors: string[] = [];
  for (const [pkg, b] of Object.entries(base.packages)) {
    const h = head.packages[pkg];
    if (!h) {
      errors.push(`${pkg}: floor removed (needs the coverage-floor-override label)`);
      continue;
    }
    if (h.lines < b.lines) errors.push(`${pkg}: line floor lowered ${b.lines} -> ${h.lines}`);
    if (h.branches < b.branches) {
      errors.push(`${pkg}: branch floor lowered ${b.branches} -> ${h.branches}`);
    }
  }
  return errors;
}

/** Added lines per file from `git diff -U0`. */
export function parseAddedLines(diff: string): Map<string, number[]> {
  const out = new Map<string, number[]>();
  let file: string | null = null;
  let next = 0;
  for (const line of diff.split('\n')) {
    if (line.startsWith('+++ ')) {
      file = line.startsWith('+++ b/') ? line.slice(6) : null;
      continue;
    }
    const hunk = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/u.exec(line);
    if (hunk) {
      next = Number(hunk[1]);
      continue;
    }
    if (file && line.startsWith('+') && !line.startsWith('+++')) {
      const list = out.get(file) ?? [];
      list.push(next);
      out.set(file, list);
      next += 1;
    }
  }
  return out;
}

export interface ChangedResult {
  readonly coverable: number;
  readonly covered: number;
  readonly uncovered: readonly string[];
}

export function changedLines(files: Merged, added: Map<string, number[]>): ChangedResult {
  let coverable = 0;
  let covered = 0;
  const uncovered: string[] = [];
  for (const [file, nums] of added) {
    if (!packageOf(file)) continue;
    const cov = files.get(file);
    if (!cov) continue;
    for (const n of nums) {
      const hit = cov.lines.get(n);
      if (hit === undefined) continue;
      coverable += 1;
      if (hit) covered += 1;
      else uncovered.push(`${file}:${n}`);
    }
  }
  return { coverable, covered, uncovered };
}

export function checkChanged(r: ChangedResult): string[] {
  if (r.coverable === 0) return [];
  const p = pct(r.covered, r.coverable);
  if (p >= CHANGED_LINES_MIN) return [];
  return [
    `changed lines: ${p}% covered (${r.covered}/${r.coverable}), needs ${CHANGED_LINES_MIN}%. Uncovered: ${r.uncovered.slice(0, 12).join(', ')}${r.uncovered.length > 12 ? ', ...' : ''}`,
  ];
}

export function renderTable(files: Merged, floors: Floors): string {
  const rows = ['| Package | Lines | Branches | Floor (lines / branches) |', '|---|---|---|---|'];
  for (const [pkg, t] of packageTallies(files)) {
    const f = floors.packages[pkg];
    rows.push(
      `| ${pkg} | ${pct(t.linesCovered, t.lines)}% | ${pct(t.branchesCovered, t.branches)}% | ${f ? `${f.lines}% / ${f.branches}%` : 'none'} |`,
    );
  }
  const all = tally(files, (f) => packageOf(f) !== null);
  rows.push(
    `| **all** | ${pct(all.linesCovered, all.lines)}% | ${pct(all.branchesCovered, all.branches)}% | |`,
  );
  return rows.join('\n');
}

export interface GitReader {
  /** `git show <spec>`; null when it fails. */
  show(spec: string): string | null;
  /** `git cat-file -e <spec>`: does the object exist. */
  exists(spec: string): boolean;
  /** `git diff -U0 <range>` limited to source; null when it fails. */
  diff(range: string): string | null;
}

const FLOORS_PATH = 'tools/ci/coverage-floors.json';

/**
 * The checks that compare this PR with its base. With a base set, both the base floors file and the
 * diff must be readable, or the run fails: a git error must never turn a check into a silent pass.
 * The one exception is a floors file that does not exist on the base at all (the first PR).
 */
export function baseChecks(
  base: string,
  head: Floors,
  merged: Merged,
  override: boolean,
  git: GitReader,
): { errors: string[]; notes: string[] } {
  const errors: string[] = [];
  const notes: string[] = [];
  const spec = `${base}:${FLOORS_PATH}`;
  let baseFloors: Floors | null = null;
  if (git.exists(spec)) {
    const text = git.show(spec);
    if (text === null) {
      errors.push(`could not read ${spec}; the ratchet cannot run`);
    } else {
      baseFloors = FloorsFile.parse(JSON.parse(text));
      errors.push(...checkRatchet(baseFloors, head, override));
    }
  }
  if (override) {
    notes.push('Floor override label is set: the ratchet is not enforced for this run.');
    if (baseFloors && JSON.stringify(baseFloors) === JSON.stringify(head)) {
      errors.push(`override label set but ${FLOORS_PATH} is unchanged in this PR`);
    }
  }
  const diff = git.diff(`${base}...HEAD`);
  if (diff === null) {
    errors.push(`could not diff ${base}...HEAD; the changed-lines rule cannot run`);
  } else {
    errors.push(...checkChanged(changedLines(merged, parseAddedLines(diff))));
  }
  return { errors, notes };
}

function loadRuns(dir: string, root: string): Merged[] {
  if (!existsSync(dir)) throw new Error(`no coverage directory at ${dir}`);
  const runs: Merged[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const file = join(dir, entry.name, 'coverage-final.json');
    if (entry.isDirectory() && existsSync(file)) {
      runs.push(parseCoverage(JSON.parse(readFileSync(file, 'utf8')) as unknown, root));
    }
  }
  if (runs.length === 0) throw new Error(`no coverage-final.json under ${dir}`);
  return runs;
}

function gitRun(root: string, args: string[]): string | null {
  try {
    return execFileSync('git', args, { cwd: root, encoding: 'utf8', maxBuffer: 1 << 28 });
  } catch {
    return null;
  }
}

export function main(argv: readonly string[], env: NodeJS.ProcessEnv, root: string): number {
  const arg = (name: string, d: string): string => {
    const i = argv.indexOf(name);
    return i >= 0 ? (argv[i + 1] ?? d) : d;
  };
  const dir = resolve(root, arg('--dir', 'coverage'));
  const base = arg('--base', '');
  const floors = FloorsFile.parse(JSON.parse(readFileSync(join(root, FLOORS_PATH), 'utf8')));
  const merged = mergeCoverage(loadRuns(dir, root));

  const errors = [
    ...checkFloors(merged, floors),
    ...checkCarriers(merged, floors, new Date().toISOString().slice(0, 10)),
  ];
  const notes: string[] = [];
  if (base) {
    const r = baseChecks(base, floors, merged, env.COVERAGE_FLOOR_OVERRIDE === '1', {
      show: (spec) => gitRun(root, ['show', spec]),
      exists: (spec) => gitRun(root, ['cat-file', '-e', spec]) !== null,
      diff: (range) => gitRun(root, ['diff', '-U0', '--no-color', range, '--', 'apps', 'packages']),
    });
    errors.push(...r.errors);
    notes.push(...r.notes);
  }

  const table = renderTable(merged, floors);
  process.stdout.write(`${table}\n`);
  if (env.GITHUB_STEP_SUMMARY) {
    const body =
      (notes.length ? `\n\n${notes.map((n) => `- ${n}`).join('\n')}` : '') +
      (errors.length ? `\n\n**Failed**\n\n${errors.map((e) => `- ${e}`).join('\n')}\n` : '');
    appendFileSync(
      env.GITHUB_STEP_SUMMARY,
      `## Coverage (unit + integration)\n\n${table}${body}\n`,
    );
  }
  for (const e of errors) process.stderr.write(`coverage: ${e}\n`);
  return errors.length === 0 ? 0 : 1;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  const root = fileURLToPath(new URL('../../', import.meta.url));
  process.exit(main(process.argv.slice(2), process.env, root));
}
