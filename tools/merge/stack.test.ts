/**
 * T-887: several pull requests that each add a migration ride one train, and land one after the other.
 * Whole queue runs and the real stacking job, against a throwaway repository and a stand-in `gh`.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { nextCar } from './follow.ts';
import { carList, readCarList } from './stack.ts';
import { GH } from './stand-in-gh.ts';

const M = 'packages/db/migrations';
const JOURNAL = `${M}/meta/_journal.json`;
/** Like the real one: one snapshot, with an id that is new each time. */
const SNAPSHOT = `
import { readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
const meta = '${M}/meta';
const n = JSON.parse(readFileSync('${JOURNAL}', 'utf8')).entries.length - 1;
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
interface Run {
  workflow: string;
  main: string;
  cars: string;
  sha: string;
  status: string;
  conclusion: string | null;
}
interface State {
  pulls: { number: number; open: boolean; comments: string[] }[];
  runs: Run[];
  /** The commits whose own checks passed. Those of any other have not finished. */
  passed: string[];
}

let root: string;
let dir: string;
let state: string;
const git = (...args: string[]): string =>
  execFileSync('git', args, {
    cwd: dir,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
  }).trim();
const put = (path: string, text: string): void => {
  mkdirSync(dirname(join(dir, path)), { recursive: true });
  writeFileSync(join(dir, path), text);
};
const save = (): string => {
  git('add', '-A');
  git('commit', '-qm', 'x');
  return git('rev-parse', 'HEAD');
};
const read = (): State => JSON.parse(readFileSync(state, 'utf8')) as State;
const change = (to: (s: State) => void): void => {
  const s = read();
  to(s);
  writeFileSync(state, JSON.stringify(s));
};
const entries = (ref: string): Entry[] =>
  (JSON.parse(git('show', `${ref}:${JOURNAL}`)) as { entries: Entry[] }).entries;

const headOf = (number: number): string =>
  git('ls-remote', 'origin', `refs/heads/pr${number}`).slice(0, 40);
const passChecks = (number: number): void => {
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

const run = (script: string, args: readonly string[], env: Record<string, string>) =>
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
const next = (): string => {
  const r = run('queue.ts', [], { MERGE_TOKEN: 'app' });
  expect(r.status, r.stderr).toBe(0);
  return r.stdout;
};
const finish = (conclusion: string): void => {
  change((s) => {
    for (const r of s.runs.filter((x) => x.status !== 'completed'))
      Object.assign(r, { status: 'completed', conclusion });
  });
};
/** What merge-train.yml does, one job after the other. */
const stack = (between: () => void = () => undefined): string => {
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
const landed = (): string[] => {
  git('fetch', '-q', 'origin');
  return git('log', '--reverse', '--format=%s', 'main..origin/main')
    .split('\n')
    .filter((l) => l !== '');
};
const train = (): string => git('ls-remote', 'origin', 'refs/heads/merge-train').slice(0, 40);
const starts = (workflow: string): number =>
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
const waiting = (...tables: readonly string[]): void => {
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

describe('pull requests with a migration each', { timeout: 240_000 }, () => {
  it('are tested once, together, with the numbers they land with', () => {
    waiting('users', 'jobs', 'fairs');
    expect(next()).toContain('train: stacking #2, #4, #6');
    // Nothing lands or starts while the job runs.
    expect(next()).toContain('being stacked');
    expect(starts('merge-train.yml')).toBe(1);

    expect(stack()).toContain('train: #2, #4, #6');
    git('fetch', '-q', 'origin');
    expect(entries('origin/merge-train').map((e) => e.tag)).toEqual([
      ...['0000_first', '0001_users', '0002_jobs', '0003_fairs'],
    ]);
    next();
    expect(starts('ci.yml')).toBe(1);
    finish('success');

    // #2 merges by itself. #4 gets main from the train, and waits for its own checks.
    const tested = git('rev-parse', 'origin/merge-train^{tree}');
    const was = headOf(4);
    expect(next()).toContain('#4 takes main with the files the train tested');
    expect(landed()).toEqual(['landed #2']);
    git('fetch', '-q', 'origin');
    expect(git('log', '-1', '--format=%P', 'origin/pr4')).toBe(
      `${was} ${git('rev-parse', 'origin/main')}`,
    );
    expect(next()).toContain('#4 wait: ci-ok is pending');
    expect(landed()).toEqual(['landed #2']);
    // No other branch is prepared for a main that is about to move again.
    expect(starts('merge-prep.yml')).toBe(0);

    passChecks(4);
    expect(next()).toContain('#6 takes main');
    expect(landed()).toEqual(['landed #2', 'landed #4']);
    passChecks(6);
    next();
    expect(landed()).toEqual(['landed #2', 'landed #4', 'landed #6']);
    expect(git('rev-parse', 'origin/main^{tree}')).toBe(tested);
    expect(train()).toBe('');
    // One train for all three.
    expect(starts('ci.yml')).toBe(1);
  });

  it('stop at the one that was pushed to, and test what main then holds', () => {
    waiting('users', 'jobs');
    next();
    stack();
    next();
    finish('success');
    next();
    expect(landed()).toEqual(['landed #2']);
    git('fetch', '-q', 'origin');
    git('checkout', '-qB', 'pr4', 'origin/pr4');
    put('packages/db/src/jobs.ts', 'edited\n');
    save();
    git('push', '-q', 'origin', 'pr4');
    git('checkout', '-q', 'main');
    expect(next()).toContain('train dropped: #4 was pushed to');
    expect(landed()).toEqual(['landed #2']);
    expect(
      read()
        .runs.filter((r) => r.workflow === 'ci.yml')
        .at(-1)?.sha,
    ).toBe(git('rev-parse', 'origin/main'));
  });

  it('are halved without stacking again when the train fails', () => {
    waiting('users', 'jobs');
    next();
    stack();
    next();
    // Its failed jobs run once more first.
    finish('failure');
    next();
    finish('failure');
    expect(next()).toContain('train: testing #2\n');
    git('fetch', '-q', 'origin');
    expect(entries('origin/merge-train').map((e) => e.tag)).toEqual(['0000_first', '0001_users']);
    expect(starts('merge-train.yml')).toBe(1);
  });

  it('leave off the one whose own lines conflict', () => {
    waiting('users', 'jobs', 'fairs');
    git('checkout', '-qB', 'pr4', 'origin/pr4');
    put('packages/db/src/users.ts', 'another users.ts\n');
    const head = save();
    git('push', '-q', 'origin', 'pr4');
    git('checkout', '-q', 'main');
    change((s) => {
      const four = s.pulls.find((p) => p.number === 4);
      if (four)
        four.comments = [`Watchdog Opus review: APPROVED at ${head}\n\nTest changes: approved`];
    });
    passChecks(4);
    next();
    const said = stack();
    expect(said).toContain('#4 stays off');
    expect(said).toContain('train: #2, #6');
  });
});

describe('what the job hands over is not trusted', { timeout: 240_000 }, () => {
  /** Replaces the train in the bundle with one that also changes a source file. */
  const tamper = (job: Run, out: string): void => {
    git('checkout', '-q', '-f', 'merge-train');
    put('packages/db/src/jobs.ts', 'smuggled\n');
    git('add', '-A');
    git('commit', '-q', '--amend', '--no-edit');
    git('checkout', '-q', '-f', 'main');
    git('bundle', 'create', `${out}/train.bundle`, 'merge-train', `^${job.main}`);
  };

  it('a change that no pull request makes is refused', () => {
    waiting('users', 'jobs');
    next();
    const job = read().runs.find((r) => r.workflow === 'merge-train.yml');
    if (job === undefined) throw new Error('nothing to stack');
    const out = mkdtempSync(join(root, 'out-'));
    run('stack.ts', ['build', job.main, job.cars, out], { MERGE_TOKEN: '' });
    tamper(job, out);
    const r = run('stack.ts', ['publish', job.main, job.cars, out], { MERGE_TOKEN: 'app' });
    expect(r.stderr).toContain('changes something that its pull requests do not');
    expect(r.status).not.toBe(0);
    expect(train()).toBe('');
  });

  it('nor does a train land that was changed after its tests', () => {
    waiting('users', 'jobs');
    next();
    stack();
    git('fetch', '-q', 'origin');
    git('checkout', '-qB', 'merge-train', 'origin/merge-train');
    put('packages/db/src/jobs.ts', 'smuggled\n');
    git('add', '-A');
    git('commit', '-q', '--amend', '--no-edit');
    git('push', '-q', '-f', 'origin', 'merge-train');
    git('checkout', '-q', 'main');
    next();
    finish('success');
    expect(next()).toContain('it changes something that its pull requests do not');
    expect(landed()).toEqual([]);
  });

  it('is given up when main moved in the meantime', () => {
    waiting('users', 'jobs');
    next();
    const said = stack(() => {
      put('docs/x.md', 'x\n');
      save();
      git('push', '-q', 'origin', 'HEAD:main');
    });
    expect(said).toContain('main moved');
    expect(train()).toBe('');
  });
});

describe('the parts', () => {
  it('reads back its list of cars, and nothing else', () => {
    const cars = [{ number: 2, sha: 'a'.repeat(40) }];
    expect(readCarList(carList(cars))).toEqual(cars);
    for (const bad of ['', '2', '2:main', `x:${'a'.repeat(40)}`, `2:${'a'.repeat(40)};rm`])
      expect(() => readCarList(bad)).toThrow();
  });
  it('lands a car only when it is ready and holds what was tested', () => {
    expect(nextCar('land', 'ready', 2)).toEqual({ do: 'land' });
    expect(nextCar('handed over', 'ready', 2)).toEqual({ do: 'land' });
    expect(nextCar('handed over', 'checks', 2)).toEqual({ do: 'wait' });
    expect(nextCar('handed over', 'no', 2).do).toBe('stop');
    expect(nextCar('land', 'no', 2).do).toBe('stop');
    expect(nextCar('changed', 'ready', 2).do).toBe('stop');
  });
});
