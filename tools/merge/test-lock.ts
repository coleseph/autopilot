/**
 * The test lock (T-809). A pull request may add tests freely. It needs a written reason and the
 * watchdog's approval when it removes or edits lines of an existing test, skips one, loosens a
 * threshold, or changes the configuration of a gate.
 *
 *   node --experimental-strip-types tools/merge/test-lock.ts --base <ref> --head <ref> [--pr <n>]
 *
 * With --pr (CI) it reads the PR body and reviews and exits 1 when the reason or approval is missing.
 * Without it, it lists what the lock would hold. CI runs the copy on the base branch, so a pull
 * request cannot loosen the rules that judge it.
 */
import { fileURLToPath } from 'node:url';
import { isRenumberOnly } from './carry.ts';
import { changesBetween, fileAt, fingerprint, git, type FileChange } from './diff.ts';
import { pullRequest, verdicts } from './github.ts';
import { REASONS } from './reasons.ts';
import { approvalFor, testChangesReason } from './review.ts';

export interface Held {
  readonly path: string;
  readonly why: string;
}

const TEST_FILE =
  /(\.(test|spec)\.[cm]?[jt]sx?$)|(^|\/)(test_[^/]+|[^/]+_test)\.py$|(^|\/)(__golden__|__snapshots__|__tests__|test|e2e)\/|\.snap$|^tools\/system-test\//u;

/** Files whose every change can switch off or narrow a gate, so any edit is held. */
const GATE_CONFIG: readonly RegExp[] = [
  /^\.github\/(workflows|actions|codeql)\//u,
  /^\.github\/(zizmor\.yml|actionlint\.yaml)$/u,
  /^\.semgrep\//u,
  /^\.(semgrepignore|trivyignore\.yaml|gitleaks\.toml|gitleaksignore|prettierignore)$/u,
  /^(vitest\.config\.ts|eslint\.config\.mjs|knip\.json|osv-scanner\.toml|\.dependency-cruiser\.cjs)$/u,
  /^tools\/(ci|merge|eslint|mutation|flake|boundaries)\//u,
  /^tools\/plan\/(trace|check_todos)\.py$/u,
  /^docs\/plan\/trace-reasons\.json$/u,
  /^infra\/\.checkov\.yaml$/u,
  /^packages\/evals\/.*(manifest|thresholds)[^/]*$/u,
];

/** Committed limits. `min` files hold floors (lower is weaker), `max` files hold ceilings. */
const LIMITS: Readonly<Record<string, 'min' | 'max'>> = {
  'tools/ci/coverage-floors.json': 'min',
  'tools/mutation/floors.json': 'min',
  'tools/ci/lint-budget.json': 'max',
  'tools/ci/unused-exports-budget.json': 'max',
  'apps/web/perf-budgets.json': 'max',
};

/** What else decides how strict the type check and the lint run are: scripts, compiler options, tool versions. */
const TOOLING =
  /(^|\/)(package\.json|tsconfig[^/]*\.json|turbo\.json|\.npmrc|\.prettierrc[^/]*)$|^pnpm-(lock|workspace)\.yaml$/u;

/** Whether a change to this file can make a gate more lenient (handed-over.ts). */
export const isGate = (path: string): boolean =>
  GATE_CONFIG.some((re) => re.test(path)) || LIMITS[path] !== undefined || TOOLING.test(path);

const SKIPS =
  /\b(describe|it|test)\.(skip|only|todo|fails|skipIf|runIf)\b|\bx(describe|it|test)\(|@(pytest\.mark\.(skip|xfail)|unittest\.skip)|\bpytest\.skip\(|\bretry:\s*\d/u;

export const isTestFile = (path: string): boolean => TEST_FILE.test(path);

// A trace id in a title, such as `(T-709 AC 2)`, is bookkeeping and not part of what a test checks.
const normal = (line: string): string =>
  line
    .replace(/\s*\(?\bT-\d+ AC ?\d[\d, -]*\)?:?/gu, '')
    .replace(/\s+/gu, ' ')
    .trim();

const isNoise = (line: string): boolean =>
  line === '' || /^(\/\/|\/\*|\*|#(?!\[))/u.test(line) || /^(import\b|\} from )/u.test(line);

type Pool = Map<string, number>;

/** Every test line the pull request adds, in any test file, so a moved test is not a lost one. */
export function addedTestLines(changes: readonly FileChange[]): Pool {
  const pool: Pool = new Map();
  for (const c of changes)
    if (isTestFile(c.path))
      for (const l of c.added.map(normal)) pool.set(l, (pool.get(l) ?? 0) + 1);
  return pool;
}

/** Lines a test lost: removed, and not among the added ones. Each added line pays for one removed. */
export function lostLines(change: FileChange, pool: Pool): string[] {
  return change.removed.map(normal).filter((l) => {
    if (isNoise(l)) return false;
    const n = pool.get(l) ?? 0;
    if (n > 0) pool.set(l, n - 1);
    return n === 0;
  });
}

type Leaves = Map<string, string | number>;
function leaves(value: unknown, at = '', out: Leaves = new Map()): Leaves {
  if (typeof value === 'number') out.set(at, value);
  else if (value !== null && typeof value === 'object' && !Array.isArray(value))
    for (const [k, v] of Object.entries(value)) leaves(v, `${at}/${k}`, out);
  else out.set(at, JSON.stringify(value));
  return out;
}

/** How a limits file got weaker. Raising a floor, lowering a ceiling or adding a floor is free. */
export function loosened(kind: 'min' | 'max', before: string, after: string): string[] {
  const a = leaves(JSON.parse(before));
  const b = leaves(JSON.parse(after));
  const out: string[] = [];
  for (const [key, old] of a) {
    const now = b.get(key);
    if (now === undefined) out.push(`${key} removed`);
    else if (typeof old === 'number' && typeof now === 'number') {
      if (kind === 'min' ? now < old : now > old) out.push(`${key} ${old} -> ${now}`);
    } else if (now !== old && key !== '/note') out.push(`${key} changed`);
  }
  if (kind === 'max') for (const key of b.keys()) if (!a.has(key)) out.push(`${key} added`);
  return out;
}

/**
 * Whether a change to this file may have made a gate more lenient for another pull request on the same
 * train (handed-over.ts). A limit that only got tighter did not, and trace-reasons.json holds one entry for
 * each criterion: the pull request that is judged passed the trace gate with its own entries.
 */
export function relaxes(
  path: string,
  before: string | undefined,
  after: string | undefined,
): boolean {
  if (path === REASONS) return false;
  const limit = LIMITS[path];
  if (limit === undefined) return isGate(path);
  if (before === undefined || after === undefined) return true;
  try {
    return loosened(limit, before, after).length > 0;
  } catch {
    return true;
  }
}

/** Existing package.json scripts that changed: CI calls the gates through them. */
export function changedScripts(before: string, after: string): string[] {
  const scripts = (text: string): Map<string, unknown> =>
    new Map(
      Object.entries((JSON.parse(text) as { scripts?: Record<string, unknown> }).scripts ?? {}),
    );
  const b = scripts(after);
  return [...scripts(before)].filter(([k, v]) => b.get(k) !== v).map(([k]) => k);
}

/** Reads one side of a changed file. */
export type ReadFile = (side: 'base' | 'head', path: string) => string | undefined;

function heldReason(c: FileChange, read: ReadFile, pool: Pool): string | undefined {
  const limit = LIMITS[c.oldPath];
  if (limit !== undefined) {
    const before = read('base', c.oldPath);
    const after = read('head', c.oldPath);
    if (before === undefined) return undefined;
    if (after === undefined) return 'limits file removed';
    const worse = loosened(limit, before, after);
    return worse.length > 0 ? `limit loosened: ${worse.slice(0, 5).join(', ')}` : undefined;
  }
  if (isTestFile(c.oldPath) && c.status !== 'added') {
    if (!isTestFile(c.path)) return `test file renamed to ${c.path}, which no runner picks up`;
    const lost = lostLines(c, pool);
    if (lost.length > 0)
      return `${lost.length} existing test line(s) ${c.status === 'deleted' ? 'deleted' : 'removed or edited'}`;
  }
  if (isTestFile(c.path)) {
    const skip = c.added.find((l) => SKIPS.test(l) && !isNoise(l.trim()));
    // A new test of a gate may plant the words; only a call in an existing file is a likely skip.
    return skip !== undefined && c.status !== 'added'
      ? `skips or narrows a test: ${skip.trim().slice(0, 80)}`
      : undefined;
  }
  if (GATE_CONFIG.some((re) => re.test(c.path) || re.test(c.oldPath)))
    return 'gate configuration changed';
  if (/(^|\/)package\.json$/u.test(c.path) && c.status === 'modified') {
    const names = changedScripts(read('base', c.path) ?? '{}', read('head', c.path) ?? '{}');
    if (names.length > 0) return `existing script(s) changed: ${names.join(', ')}`;
  }
  return undefined;
}

export function heldChanges(changes: readonly FileChange[], read: ReadFile): Held[] {
  const pool = addedTestLines(changes);
  return changes.flatMap((c) => {
    const why = heldReason(c, read, pool);
    return why === undefined ? [] : [{ path: c.path, why }];
  });
}

export interface Lock {
  readonly held: readonly Held[];
  /** Hash of the held files' changes: an approval stays valid while this is unchanged. */
  readonly print: string;
}

export function lockBetween(base: string, head: string, cwd?: string): Lock {
  const changes = changesBetween(base, head, cwd);
  const from = git(['merge-base', base, head], cwd).trim();
  const held = heldChanges(changes, (side, path) =>
    fileAt(side === 'base' ? from : head, path, cwd),
  );
  const paths = new Set(held.map((h) => h.path));
  return { held, print: fingerprint(changes.filter((c) => paths.has(c.path))) };
}

/**
 * Whether an approval given at `approved` covers `head`. Either the held changes are the same, or the whole
 * change is by the queue's own rule (carry.ts), which leaves out files that are built from others: a train
 * rebuilds those for the main it was tested on, and CI compares each with what its generator writes.
 */
export function covers(base: string, approved: string, head: string, cwd?: string): boolean {
  return (
    lockBetween(base, approved, cwd).print === lockBetween(base, head, cwd).print ||
    isRenumberOnly(base, approved, head, cwd)
  );
}

function main(argv: readonly string[]): number {
  const arg = (name: string): string | undefined => {
    const i = argv.indexOf(name);
    return i < 0 ? undefined : argv[i + 1];
  };
  const base = arg('--base') ?? 'origin/main';
  const head = arg('--head') ?? 'HEAD';
  const lock = lockBetween(base, head);
  if (lock.held.length === 0) {
    console.log('test lock: no existing test, limit or gate was changed.');
    return 0;
  }
  console.log(
    `test lock: ${lock.held.length} change(s) need a reason and the watchdog's approval:`,
  );
  for (const h of lock.held) console.log(`  ${h.path}: ${h.why}`);
  const number = arg('--pr');
  if (number === undefined) return 0;

  const problems: string[] = [];
  if (testChangesReason(pullRequest(Number(number)).body) === undefined)
    problems.push('Fill in the "## Test changes" section of the PR body: what changed and why.');
  const approval = approvalFor(verdicts(Number(number)), (sha) => covers(base, sha, head), true);
  if (!approval.ok) problems.push(approval.why);
  for (const p of problems) console.log(`::error::test lock: ${p}`);
  if (problems.length > 0) console.log('Then re-run this job; it reads the PR again.');
  return problems.length > 0 ? 1 : 0;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) process.exit(main(process.argv.slice(2)));
