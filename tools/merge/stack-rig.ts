/** What the whole-queue tests share (T-887): a throwaway repository, a stand-in `gh`, and the jobs. */
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, expect } from 'vitest';
import { GH } from './stand-in-gh.ts';

export const M = 'packages/db/migrations';
const JOURNAL = `${M}/meta/_journal.json`;
/** Like the real one: one snapshot, with an id that is new each time. */
const SNAPSHOT = `
import { readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
const meta = '${M}/meta';
export const n = JSON.parse(readFileSync('${JOURNAL}', 'utf8')).entries.length - 1;
for (const f of readdirSync(meta)) if (f.endsWith('_snapshot.json')) rmSync(meta + '/' + f);
writeFileSync(meta + '/' + String(n).padStart(4, '0') + '_snapshot.json', JSON.stringify({ id: randomUUID() }) + '\\n');
`;
interface Entry {
  idx: number;
  version: string;
  when: number;
  tag: string;
  breakpoints: boolean;
}
export interface Run {
  workflow: string;
  main: string;
  cars: string;
  sha: string;
  status: string;
  conclusion: string | null;
}
interface State {
  pulls: { number: number; open: boolean; comments: string[]; first?: boolean }[];
  runs: Run[];
  /** The commits whose own checks passed. Those of any other have not finished. */
  passed: string[];
}

export let root: string;
let dir: string;
let state: string;
export const git = (...args: string[]): string =>
  execFileSync('git', args, {
    cwd: dir,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
  }).trim();
export const put = (path: string, text: string): void => {
  mkdirSync(dirname(join(dir, path)), { recursive: true });
  writeFileSync(join(dir, path), text);
};
export const save = (): string => {
  git('add', '-A');
  git('commit', '-qm', 'x');
  return git('rev-parse', 'HEAD');
};
export const read = (): State => JSON.parse(readFileSync(state, 'utf8')) as State;
export const change = (to: (s: State) => void): void => {
  const s = read();
  to(s);
  writeFileSync(state, JSON.stringify(s));
};
export const entries = (ref: string): Entry[] =>
  (JSON.parse(git('show', `${ref}:${JOURNAL}`)) as { entries: Entry[] }).entries;

export const headOf = (number: number): string =>
  git('ls-remote', 'origin', `refs/heads/pr${number}`).slice(0, 40);
export const passChecks = (number: number): void => {
  change((s) => s.passed.push(headOf(number)));
};

/** Opens an approved pull request with one migration, made ready for today's main. */
function open(number: number, name: string): void {
  git('checkout', '-qB', `pr${number}`, 'origin/main');
  const journal = JSON.parse(readFileSync(join(dir, JOURNAL), 'utf8')) as { entries: Entry[] };
  const last = journal.entries.at(-1);
  if (last === undefined) throw new Error('the journal is empty');
  const tag = `${String(last.idx + 1).padStart(4, '0')}_${name}`;
  journal.entries.push({ ...last, idx: last.idx + 1, when: last.when + 10, tag });
  put(JOURNAL, `${JSON.stringify(journal, null, 2)}\n`);
  put(`${M}/${tag}.sql`, `CREATE TABLE ${name} ();\n`);
  put(`packages/db/src/${name}.ts`, `// migration ${tag}\n`);
  execFileSync('node', ['packages/db/scripts/refresh-snapshot.mjs'], { cwd: dir });
  const head = save();
  git('push', '-q', '-f', 'origin', `pr${number}`);
  const approval = `Watchdog Opus review: APPROVED at ${head}\n\nTest changes: approved`;
  change((s) => s.pulls.push({ number, open: true, comments: [approval] }));
  passChecks(number);
}

export const run = (script: string, args: readonly string[], env: Record<string, string>) =>
  spawnSync(
    process.execPath,
    [
      ...['--experimental-strip-types', '--no-warnings'],
      ...[fileURLToPath(new URL(script, import.meta.url)), ...args],
    ],
    {
      cwd: dir,
      encoding: 'utf8',
      env: {
        ...process.env,
        PATH: `${root}/bin:${process.env['PATH'] ?? ''}`,
        FAKE_REMOTE: join(root, 'remote.git'),
        FAKE_STATE: state,
        GITHUB_REPOSITORY: 'coleseph/autopilot',
        GITHUB_ACTIONS: 'true',
        GITHUB_STEP_SUMMARY: join(root, 'summary.md'),
        MERGE_RETRY_SECONDS: '0',
        GH_TOKEN: 'workflow',
        ...env,
      },
    },
  );
export const next = (): string => {
  const r = run('queue.ts', [], { MERGE_TOKEN: 'app' });
  expect(r.status, r.stderr).toBe(0);
  return r.stdout;
};
export const finish = (conclusion: string): void => {
  change((s) => {
    for (const r of s.runs.filter((x) => x.status !== 'completed'))
      Object.assign(r, { status: 'completed', conclusion });
  });
};
/** What merge-train.yml does, one job after the other. */
export const stack = (between: () => void = () => undefined): string => {
  const job = read().runs.find((r) => r.workflow === 'merge-train.yml' && r.status === 'queued');
  if (job === undefined) throw new Error('nothing to stack');
  const out = mkdtempSync(join(root, 'out-'));
  const built = run('stack.ts', ['build', job.main, job.cars, out], { MERGE_TOKEN: '' });
  expect(built.status, built.stderr).toBe(0);
  git('checkout', '-q', '-f', '--detach', 'origin/main');
  between();
  git('fetch', '-q', 'origin');
  const done = run('stack.ts', ['publish', job.main, job.cars, out], { MERGE_TOKEN: 'app' });
  change((s) => {
    for (const r of s.runs.filter((x) => x.workflow === 'merge-train.yml'))
      Object.assign(r, { status: 'completed', conclusion: 'success' });
  });
  return `${built.stdout}${done.stdout}${done.stderr}`;
};
export const landed = (): string[] => {
  git('fetch', '-q', 'origin');
  return git('log', '--reverse', '--format=%s', 'main..origin/main')
    .split('\n')
    .filter((l) => l !== '');
};
export const train = (): string =>
  git('ls-remote', 'origin', 'refs/heads/merge-train').slice(0, 40);
export const starts = (workflow: string): number =>
  read().runs.filter((r) => r.workflow === workflow).length;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'stack-'));
  mkdirSync(join(root, 'bin'));
  writeFileSync(join(root, 'bin/gh'), GH);
  chmodSync(join(root, 'bin/gh'), 0o755);
  state = join(root, 'state.json');
  writeFileSync(state, JSON.stringify({ pulls: [], runs: [], passed: [] }));
  dir = join(root, 'repo');
  mkdirSync(dir);
  git('init', '-q', '-b', 'main');
  git('config', 'user.email', 't@example.test');
  git('config', 'user.name', 't');
  put('apps/web/package.json', JSON.stringify({ name: '@autopilot/web' }));
  put('packages/db/package.json', JSON.stringify({ name: '@autopilot/db' }));
  put('packages/db/scripts/refresh-snapshot.mjs', SNAPSHOT);
  put('.github/workflows/slow.yml', 'name: slow\n');
  put('pnpm-lock.yaml', 'lock\n');
  put(`${M}/0000_first.sql`, 'SELECT 1;\n');
  const first: Entry = { idx: 0, version: '7', when: 1, tag: '0000_first', breakpoints: true };
  put(JOURNAL, `${JSON.stringify({ version: '7', dialect: 'pg', entries: [first] }, null, 2)}\n`);
  put(`${M}/meta/0000_snapshot.json`, '{}\n');
  save();
  execFileSync('git', ['clone', '-q', '--bare', dir, join(root, 'remote.git')], {
    stdio: 'ignore',
  });
  git('remote', 'add', 'origin', join(root, 'remote.git'));
  git('fetch', '-q', 'origin');
});
afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

/** #2, #4 and so on each add a migration, and main moved, so all of them need a train. */
export const waiting = (...tables: readonly string[]): void => {
  tables.forEach((t, i) => {
    open(2 * (i + 1), t);
  });
  git('checkout', '-q', '--detach', 'origin/main');
  put('packages/db/src/main.ts', 'main\n');
  save();
  git('push', '-q', 'origin', 'HEAD:main');
  git('fetch', '-q', 'origin');
  git('checkout', '-qB', 'main', 'origin/main');
};

/** Pushes another commit to an approved pull request, and approves that. */
export function amend(number: number, files: Readonly<Record<string, string>>): void {
  git('checkout', '-qB', `pr${number}`, `origin/pr${number}`);
  for (const [path, text] of Object.entries(files)) put(path, text);
  const head = save();
  git('push', '-q', 'origin', `pr${number}`);
  git('checkout', '-q', 'main');
  change((s) => {
    const pull = s.pulls.find((p) => p.number === number);
    if (pull)
      pull.comments = [`Watchdog Opus review: APPROVED at ${head}\n\nTest changes: approved`];
  });
  passChecks(number);
}
