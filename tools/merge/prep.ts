/**
 * Makes the current branch ready to merge, with no judgement calls (T-809):
 *
 *   pnpm merge:prep            merge main, renumber migrations, refresh generated files, commit
 *   pnpm merge:prep --queue    the same, then push and add the `merge-queue` label to the PR
 *
 * Generated files that conflict are rebuilt, and rows that both sides added to a list are both kept
 * (rows.ts). Any other conflict stops the script with the tree as it was: that one needs a person or a
 * session to decide.
 *
 * .github/workflows/merge-prep.yml runs the same thing for an approved pull request that conflicts.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { git } from './diff.ts';
import { addLabel, fromThisRepo, openPulls } from './github.ts';
import { Journal, planMigrations, renameTags } from './renumber.ts';
import { mergeReasons, REASONS } from './reasons.ts';
import { byHand, isPartGenerated } from './part-generated.ts';
import { keepBothRows, MARKER_SIZE, rowName } from './rows.ts';

const MIGRATIONS = 'packages/db/migrations';
export const JOURNAL = `${MIGRATIONS}/meta/_journal.json`;
// Not generated any more (the matrix is built in CI), but still listed: open branches carry the old
// committed matrix, and on a conflict prep gives them main's copy.
const TRACE = 'docs/plan/16_TRACEABILITY.md';
export const LOCKFILE = 'pnpm-lock.yaml';
/**
 * Two branches that each lower it always conflict, and prep takes main's copy. CI counts again and never
 * lets it rise (T-818), so at worst the budget stays a little above the count until somebody lowers it.
 */
export const EXPORTS_BUDGET = 'tools/ci/unused-exports-budget.json';
/**
 * What the branch is prepared for. The merge train prepares one for main as it will be once the pull
 * requests ahead of it have landed (stack.ts), and names that commit here.
 */
export const ONTO = 'MERGE_PREP_ONTO';
const MAIN = process.env[ONTO] ?? 'origin/main';
/** What to do about a conflict that a move on main causes, for branches from before it. */
const HINTS: ReadonlyMap<string, string> = new Map([
  [
    'docs/security/register/classification.py',
    "take main's copy and put your tables in a new file, docs/security/register/tables/<area>.py (T-861)",
  ],
]);
const withHint = (path: string): string => {
  const hint = HINTS.get(path);
  return hint === undefined ? path : `${path} (${hint})`;
};

const isSnapshot = (p: string): boolean =>
  /^packages\/db\/migrations\/meta\/\d+_snapshot\.json$/u.test(p);
/**
 * Files built from the data registers (docs/security/register and the classification). Every one is
 * rebuilt and compared in full in CI by `pnpm ci:generated` (generated.ts). So the reviewers read the
 * register, never these, and prep rebuilds them on main's base, because each carries counts or a hash of
 * the whole register that every other register change moves.
 */
export const REGISTER_OUTPUTS: readonly string[] = [
  'docs/security/data-classification.md',
  'docs/security/asvs-map.md',
  'docs/security/masvs-map.md',
  'docs/security/abuse-cases.md',
  'docs/security/threat-model.md',
  'docs/security/launch-gate.md',
  'docs/security/launch-gate.json',
  'docs/legal/subprocessors.md',
  'packages/contracts/src/ai-consent.generated.ts',
  'packages/contracts/src/send-approval.generated.ts',
  'packages/core/src/privacy/register.generated.ts',
  'packages/llm-gateway/src/register.generated.ts',
  'packages/observability/src/classification.generated.ts',
];
/** The generators of REGISTER_OUTPUTS, each run only when its script is in the tree. */
export const REGISTER_GENERATORS: readonly (readonly [string, string])[] = [
  ['python3', 'docs/security/tools/gen.py'],
  // It counts the threats nobody has re-reviewed, so two branches that each add one both move its count.
  ['python3', 'docs/security/tools/launch_gate.py'],
  ['python3', 'packages/llm-gateway/scripts/gen_register.py'],
  ['node', 'tools/observability/gen-classification.mjs'],
  ['python3', 'tools/privacy/gen-register.py'],
];
/** Outputs a generator writes unformatted; prettier runs on them after (as `pnpm gen:privacy` does). */
export const FORMAT_AFTER: readonly string[] = ['packages/core/src/privacy/register.generated.ts'];

interface Build {
  readonly outputs: readonly string[];
  /** The script that writes them. A branch from before it existed is left alone. */
  readonly script: string;
  readonly command: readonly [string, ...string[]];
  readonly env?: Readonly<Record<string, string>>;
  /** The script writes it unformatted. */
  readonly format?: true;
  /** The test that compares it in full, for one too slow to rebuild in `pnpm ci:generated`. */
  readonly comparedBy?: string;
}
/**
 * Other files built from reviewed source, each compared in full in CI: by `pnpm ci:generated`, or by the
 * test in `comparedBy`. They are slower to build or rarely move, so prep rebuilds them only when main and
 * the branch both changed one (T-861).
 */
export const BUILDS: readonly Build[] = [
  {
    outputs: [
      'packages/contracts/src/openapi.json',
      'packages/contracts/src/client/index.ts',
      'packages/contracts/src/generated/sensitive-fields.ts',
    ],
    script: 'tools/api/gen.ts',
    command: ['pnpm', 'gen:api'],
  },
  {
    outputs: ['.semgrep/s3-fields.generated.yml'],
    script: 'tools/ci/gen-s3-fields.py',
    command: ['python3', '-B', 'tools/ci/gen-s3-fields.py'],
  },
  {
    outputs: ['infra/test/__snapshots__/snapshot.test.ts.snap'],
    script: 'infra/test/snapshot.test.ts',
    comparedBy: 'infra/test/snapshot.test.ts',
    command: ['pnpm', 'exec', 'vitest', 'run', 'infra/test/snapshot.test.ts', '-u'],
  },
  {
    outputs: ['infra/test/fixtures/auto-lane-flat.json'],
    script: 'infra/test/auto-lane-split.test.ts',
    comparedBy: 'infra/test/auto-lane-split.test.ts',
    command: ['pnpm', 'exec', 'vitest', 'run', 'infra/test/auto-lane-split.test.ts'],
    env: { UPDATE_AUTO_LANE_FIXTURE: '1' },
    format: true,
  },
];

export const isGenerated = (p: string): boolean =>
  p === JOURNAL ||
  p === TRACE ||
  p === LOCKFILE ||
  p === EXPORTS_BUDGET ||
  isSnapshot(p) ||
  REGISTER_OUTPUTS.includes(p) ||
  BUILDS.some((b) => b.outputs.includes(p));

/** Files whose conflicts need more than main's copy and a generator. */
const isSource = (p: string): boolean => !isGenerated(p) || isPartGenerated(p);

const run = (cmd: string, args: readonly string[], env: Build['env'] = {}): void => {
  execFileSync(cmd, [...args], { stdio: 'inherit', env: { ...process.env, ...env } });
};
const lines = (s: string): string[] => s.split('\n').filter((l) => l !== '');
const journalAt = (ref: string): Journal =>
  Journal.parse(JSON.parse(git(['show', `${ref}:${JOURNAL}`])));
const sqlAt = (ref: string): string[] =>
  lines(git(['ls-tree', '--name-only', ref, `${MIGRATIONS}/`])).filter((p) => p.endsWith('.sql'));
const tagOf = (path: string): string => path.slice(MIGRATIONS.length + 1, -'.sql'.length);

/** Main's migrations are immutable: the branch must hold each one byte for byte. */
function assertMainMigrationsKept(branch: string): void {
  const base = git(['merge-base', MAIN, branch]).trim();
  const touched = lines(
    git(['diff', '--name-status', '--no-renames', base, branch, '--', `${MIGRATIONS}/*.sql`]),
  ).filter((l) => !l.startsWith('A'));
  if (touched.length > 0)
    throw new Error(
      `the branch changes migrations that are already merged:\n${touched.join('\n')}`,
    );
}

/** The file with both sides' new rows, or undefined when its conflict is more than that. */
function bothRows(path: string): { text: string; rows: readonly string[] } | undefined {
  const name = rowName(path);
  // Stages 1 to 3 of a conflicted file: the common ancestor, the branch's side and main's side.
  const stages = lines(git(['ls-files', '--unmerged', '--', path])).length;
  if (stages !== 3) return undefined;
  if (path === REASONS) {
    const [base, branch, main] = [1, 2, 3].map((n) => git(['show', `:${n}:${path}`]));
    const text = mergeReasons(base ?? '', main ?? '', branch ?? '');
    return text === undefined ? undefined : { text, rows: ['merged by criterion'] };
  }
  const prose = isPartGenerated(path);
  if (name === undefined && !prose) return undefined;
  const dir = mkdtempSync(join(tmpdir(), 'merge-prep-'));
  try {
    const [base, branch, main] = [1, 2, 3].map((n) => {
      const file = join(dir, String(n));
      const text = git(['show', `:${n}:${path}`]);
      writeFileSync(file, prose ? byHand(text) : text);
      return file;
    }) as [string, string, string];
    // `git merge-file` exits with the number of conflicts, so its output is written to main's copy.
    try {
      git(['merge-file', '--diff3', `--marker-size=${MARKER_SIZE}`, main, base, branch]);
    } catch {
      // Two edits of the same prose are for a person. In a list, the conflicts are what keepBothRows reads.
      if (name === undefined) return undefined;
    }
    if (name === undefined)
      return { text: readFileSync(main, 'utf8'), rows: ['the prose; the rest is rebuilt'] };
    return keepBothRows(readFileSync(main, 'utf8'), name);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function mergeMain(): void {
  try {
    git(['merge', '--no-ff', '--no-commit', MAIN]);
  } catch {
    const conflicts = lines(git(['diff', '--name-only', '--diff-filter=U']));
    const source = conflicts.filter(isSource);
    const kept = new Map(source.map((p) => [p, bothRows(p)] as const));
    const manual = source.filter((p) => kept.get(p) === undefined);
    if (conflicts.length === 0 || manual.length > 0) {
      git(['merge', '--abort']);
      throw new Error(
        `merge main by hand and resolve these, then run this again:\n${manual.map(withHint).join('\n') || '(git merge failed)'}`,
      );
    }
    for (const [p, both] of kept) {
      if (both === undefined) continue;
      writeFileSync(p, both.text);
      git(['add', '--', p]);
      console.log(`kept the rows of both sides in ${p}: ${both.rows.join(', ')}`);
    }
    for (const p of conflicts.filter((c) => !isSource(c))) {
      if (git(['ls-tree', '--name-only', MAIN, '--', p]) === '') git(['rm', '-q', '-f', '--', p]);
      else git(['checkout', MAIN, '--', p]);
    }
  }
}

function renumber(branch: string, now: number): void {
  const onMain = new Set(sqlAt(MAIN));
  const own = sqlAt(branch)
    .filter((p) => !onMain.has(p))
    .map(tagOf);
  if (own.length === 0) return;
  const { journal, renames } = planMigrations(journalAt(MAIN), journalAt(branch), own, now);
  // Two steps, so 0093 -> 0094 cannot land on the branch's own 0094.
  for (const r of renames)
    renameSync(`${MIGRATIONS}/${r.from}.sql`, `${MIGRATIONS}/${r.from}.sql.moving`);
  for (const r of renames) {
    renameSync(`${MIGRATIONS}/${r.from}.sql.moving`, `${MIGRATIONS}/${r.to}.sql`);
    console.log(`migration ${r.from} -> ${r.to}`);
  }
  writeFileSync(JOURNAL, `${JSON.stringify(journal, null, 2)}\n`);
  git(['add', '--all', '--', MIGRATIONS]);
  if (renames.length > 0) {
    const mine = lines(git(['diff', '--cached', '--name-only', '--diff-filter=d', MAIN]));
    for (const p of mine.filter((f) => isSource(f) && existsSync(f))) {
      const before = readFileSync(p, 'utf8');
      const after = renameTags(before, renames);
      if (after !== before) {
        writeFileSync(p, after);
        git(['add', '--', p]);
      }
      for (const r of renames) {
        const n = r.from.slice(0, 4);
        if (new RegExp(`\\b${n}\\b`, 'u').test(after))
          console.log(`check by eye: ${p} still mentions ${n} (now ${r.to.slice(0, 4)}?)`);
      }
    }
  }
}

/** Whether the staged tree differs from `ref` in the schema or in a migration. */
const schemaMoved = (ref: string): boolean =>
  git([
    ...['diff', '--cached', '--name-only', ref, '--'],
    ...['packages/db/src/schema', `${MIGRATIONS}/*.sql`, JOURNAL],
  ]) !== '';

/**
 * The snapshot carries a random id, so a needless rebuild would make every branch differ from main
 * and overlap with every other one. With main's schema the branch keeps main's snapshot; otherwise
 * it is rebuilt only when the schema or the numbering moved.
 */
function refreshSnapshot(): void {
  if (!schemaMoved(MAIN)) {
    // `--no-overlay` also removes a snapshot that only the branch has, such as from an earlier prep.
    git(['checkout', '--no-overlay', MAIN, '--', `${MIGRATIONS}/meta`]);
    return;
  }
  const last = Journal.parse(JSON.parse(readFileSync(JOURNAL, 'utf8'))).entries.length - 1;
  const file = `${MIGRATIONS}/meta/${String(last).padStart(4, '0')}_snapshot.json`;
  if (!existsSync(file) || schemaMoved('HEAD'))
    run('node', ['packages/db/scripts/refresh-snapshot.mjs']);
}

/** Rebuilds the outputs in BUILDS that main and the branch both changed since they parted. */
function refreshBuilds(base: string, branch: string): void {
  const changed = (ref: string): string[] =>
    lines(git(['diff', '--name-only', '--no-renames', base, ref]));
  const [ours, theirs] = [changed(branch), changed(MAIN)];
  for (const b of BUILDS) {
    if (!existsSync(b.script)) continue;
    if (!b.outputs.some((p) => ours.includes(p) && theirs.includes(p))) continue;
    const [cmd, ...args] = b.command;
    run(cmd, args, b.env);
    const present = b.outputs.filter((p) => existsSync(p));
    if (b.format === true) run('pnpm', ['exec', 'prettier', '--write', ...present]);
    git(['add', '--', ...present]);
  }
}

function refreshGenerated(base: string, branch: string): void {
  if (git(['diff', '--cached', '--name-only', 'HEAD', '--', '*package.json', LOCKFILE]) !== '')
    run('pnpm', ['install', '--no-frozen-lockfile', '--ignore-scripts']);
  refreshSnapshot();
  refreshRegisterOutputs();
  refreshBuilds(base, branch);
  git(['add', '--all', '--', LOCKFILE, `${MIGRATIONS}/meta`]);
}

/** Rebuilds the register outputs from the merged registers; unchanged when the registers are. */
function refreshRegisterOutputs(): void {
  for (const [cmd, script] of REGISTER_GENERATORS)
    if (existsSync(script)) run(cmd, cmd === 'python3' ? ['-B', script] : [script]);
  const unformatted = FORMAT_AFTER.filter((p) => existsSync(p));
  if (unformatted.length > 0) run('pnpm', ['exec', 'prettier', '--write', ...unformatted]);
  const present = REGISTER_OUTPUTS.filter((p) => existsSync(p));
  if (present.length > 0) git(['add', '--', ...present]);
}

function commit(message: string): boolean {
  const merging = existsSync(git(['rev-parse', '--git-path', 'MERGE_HEAD']).trim());
  if (!merging && git(['diff', '--cached', '--name-only']) === '') return false;
  git(['commit', '-q', '-m', message]);
  return true;
}

export function prep(now: number): void {
  if (git(['status', '--porcelain', '--untracked-files=no']) !== '')
    throw new Error('commit or stash your changes first');
  const branch = git(['rev-parse', '--abbrev-ref', 'HEAD']).trim();
  if (branch === 'main' || branch === 'HEAD') throw new Error('check out the PR branch first');
  run('git', ['fetch', '-q', 'origin', 'main']);
  if (git(['rev-parse', '--is-shallow-repository']).trim() === 'true')
    run('git', ['fetch', '-q', '--unshallow', 'origin']);
  const start = git(['rev-parse', 'HEAD']).trim();
  assertMainMigrationsKept(start);
  const base = git(['merge-base', MAIN, start]).trim();
  mergeMain();
  try {
    renumber(start, now);
    refreshGenerated(base, start);
  } catch (e) {
    // A generator that refuses the merged source, or died: the branch goes back to where it was.
    git(['reset', '-q', '--hard', start]);
    throw e;
  }
  commit('merge:prep: take main, number migrations and refresh generated files');
}

function queue(): void {
  const branch = git(['rev-parse', '--abbrev-ref', 'HEAD']).trim();
  run('git', ['push', '-u', 'origin', branch]);
  const sha = git(['rev-parse', 'HEAD']).trim();
  const pull = openPulls().find((p) => fromThisRepo(p) && p.head.sha === sha);
  if (pull === undefined) {
    console.log('pushed. Open the pull request, then add the label `merge-queue`.');
    return;
  }
  addLabel(pull.number, 'merge-queue');
  console.log(`#${pull.number} is in the merge queue.`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    prep(Date.now());
    if (process.argv.includes('--queue')) queue();
  } catch (e) {
    console.error(`merge:prep stopped: ${e instanceof Error ? e.message : String(e)}`);
    process.exit(1);
  }
}
