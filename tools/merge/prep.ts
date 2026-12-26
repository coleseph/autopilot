/**
 * Makes the current branch ready to merge, with no judgement calls (T-809):
 *
 *   pnpm merge:prep            merge main, renumber migrations, refresh generated files, commit
 *   pnpm merge:prep --queue    the same, then push and add the `merge-queue` label to the PR
 *
 * Generated files that conflict are rebuilt. A conflict in any other file stops the script with the
 * tree as it was: that one needs a person or a session to decide.
 *
 * .github/workflows/merge-prep.yml runs the same thing for an approved pull request that conflicts.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { git } from './diff.ts';
import { addLabel, fromThisRepo, openPulls } from './github.ts';
import { Journal, planMigrations, renameTags } from './renumber.ts';

const MIGRATIONS = 'packages/db/migrations';
export const JOURNAL = `${MIGRATIONS}/meta/_journal.json`;
// Not generated any more (the matrix is built in CI), but still listed: open branches carry the old
// committed matrix, and on a conflict prep gives them main's copy.
const TRACE = 'docs/plan/16_TRACEABILITY.md';
export const LOCKFILE = 'pnpm-lock.yaml';
const MAIN = 'origin/main';

const isSnapshot = (p: string): boolean =>
  /^packages\/db\/migrations\/meta\/\d+_snapshot\.json$/u.test(p);
/**
 * Files built from the data registers (docs/security/register and the classification). Every one is
 * checked against its generator in CI: docs/security/tools/check.py for the security docs and the two
 * contracts files, the llm-gateway and observability register tests for the other two. So the reviewers
 * read the register, never these, and prep rebuilds them on main's base, because each carries counts or
 * a hash of the whole register that every other register change moves.
 */
export const REGISTER_OUTPUTS: readonly string[] = [
  'docs/security/data-classification.md',
  'docs/security/asvs-map.md',
  'docs/security/masvs-map.md',
  'docs/security/abuse-cases.md',
  'docs/security/threat-model.md',
  'docs/legal/subprocessors.md',
  'packages/contracts/src/ai-consent.generated.ts',
  'packages/contracts/src/send-approval.generated.ts',
  'packages/core/src/privacy/register.generated.ts',
  'packages/llm-gateway/src/register.generated.ts',
  'packages/observability/src/classification.generated.ts',
];
/** The generators of REGISTER_OUTPUTS, each run only when its script is in the tree. */
const REGISTER_GENERATORS: readonly (readonly [string, string])[] = [
  ['python3', 'docs/security/tools/gen.py'],
  ['python3', 'packages/llm-gateway/scripts/gen_register.py'],
  ['node', 'tools/observability/gen-classification.mjs'],
  ['python3', 'tools/privacy/gen-register.py'],
];
/** Outputs a generator writes unformatted; prettier runs on them after (as `pnpm gen:privacy` does). */
const FORMAT_AFTER: readonly string[] = ['packages/core/src/privacy/register.generated.ts'];
export const isGenerated = (p: string): boolean =>
  p === JOURNAL || p === TRACE || p === LOCKFILE || isSnapshot(p) || REGISTER_OUTPUTS.includes(p);

const run = (cmd: string, args: readonly string[], cwd = '.'): void => {
  execFileSync(cmd, [...args], { cwd, stdio: 'inherit' });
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

function mergeMain(): void {
  try {
    git(['merge', '--no-ff', '--no-commit', MAIN]);
  } catch {
    const conflicts = lines(git(['diff', '--name-only', '--diff-filter=U']));
    const manual = conflicts.filter((p) => !isGenerated(p));
    if (conflicts.length === 0 || manual.length > 0) {
      git(['merge', '--abort']);
      throw new Error(
        `merge main by hand and resolve these, then run this again:\n${manual.join('\n') || '(git merge failed)'}`,
      );
    }
    for (const p of conflicts) {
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
    for (const p of mine.filter((f) => !isGenerated(f) && existsSync(f))) {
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

function refreshGenerated(): void {
  if (git(['diff', '--cached', '--name-only', 'HEAD', '--', '*package.json', LOCKFILE]) !== '')
    run('pnpm', ['install', '--no-frozen-lockfile', '--ignore-scripts']);
  refreshSnapshot();
  refreshRegisterOutputs();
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
  mergeMain();
  renumber(start, now);
  refreshGenerated();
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
