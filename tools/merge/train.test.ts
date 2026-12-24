/** T-809: the merge train, and whole queue runs against a throwaway repository and a stand-in `gh`. */
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { carMessage, combine, nextStep, readCars, type Train, type TestResult } from './train.ts';

const A = 'a'.repeat(40);
const B = 'b'.repeat(40);
const C = 'c'.repeat(40);

describe('nextStep', () => {
  const train: Train = {
    head: 'head',
    base: 'main',
    cars: [
      { number: 2, sha: A },
      { number: 4, sha: B },
      { number: 6, sha: C },
    ],
  };
  const ready = new Map([
    [2, A],
    [4, B],
    [6, C],
  ]);
  const step = (r: TestResult, t = train, m = 'main', q = ready): string =>
    nextStep(t, m, q, () => r).do;

  it('lands only what passed together on the main it was tested on', () => {
    expect(step('success')).toBe('land');
    expect(step('pending')).toBe('wait');
    expect(step('cancelled')).toBe('drop');
    expect(step('success', train, 'moved')).toBe('drop');
    expect(step('success', { ...train, cars: [] })).toBe('drop');
    expect(step('success', { ...train, stray: 'x' })).toBe('drop');
  });
  it('drops the train when a pull request on it was pushed to, unlabelled or lost its approval', () => {
    const { do: did } = nextStep(
      train,
      'main',
      new Map([
        [2, A],
        [4, C],
        [6, C],
      ]),
      () => 'success',
    );
    expect(did).toBe('drop');
    expect(
      step(
        'success',
        train,
        'main',
        new Map([
          [2, A],
          [4, B],
        ]),
      ),
    ).toBe('drop');
  });
  it('tries the first half after a failure, down to the one that fails alone', () => {
    expect(nextStep(train, 'main', ready, () => 'failure')).toEqual({
      do: 'halve',
      cars: train.cars.slice(0, 2),
    });
    const one = { ...train, cars: train.cars.slice(0, 1) };
    expect(nextStep(one, 'main', ready, () => 'failure')).toEqual({
      do: 'reject',
      car: { number: 2, sha: A },
    });
  });
});

describe('the train branch', () => {
  it('reads back the cars it wrote, and no other commit', () => {
    const car = { number: 2, sha: A };
    expect(readCars([`${C} ${A}\t${carMessage(car)}`])).toEqual({ cars: [car] });
    const stray = `${C} ${B}\tfix`;
    expect(readCars([`${C} ${A}\t${carMessage(car)}`, stray])).toEqual({ cars: [], stray });
    // A merge of another commit than the one it names, and a commit that merges nothing.
    expect(readCars([`${C} ${B}\t${carMessage(car)}`]).cars).toEqual([]);
    expect(readCars([`${A}\t${carMessage(car)}`]).cars).toEqual([]);
  });
  it('passes only when every workflow passed', () => {
    expect(combine(['success', 'success'])).toBe('success');
    expect(combine(['success', 'pending'])).toBe('pending');
    expect(combine(['pending', 'failure'])).toBe('failure');
    expect(combine(['cancelled', 'success'])).toBe('cancelled');
  });
});

/** Answers the queue's REST calls from a bare repository and a state file. */
const GH = String.raw`#!/usr/bin/env node
const fs = require('node:fs');
const { execFileSync } = require('node:child_process');
const [remote, stateFile] = [process.env.FAKE_REMOTE, process.env.FAKE_STATE];
const s = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
const git = (...a) => execFileSync('git', a, { cwd: remote, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
const args = process.argv.slice(3);
const url = args[0].replace('repos/coleseph/autopilot/', '');
const field = (k) => (args.find((a) => a.startsWith(k + '=')) || '').slice(k.length + 1);
const verb = args.includes('-X') ? args[args.indexOf('-X') + 1] : 'GET';
const [path, query = ''] = url.split('?');
const q = new URLSearchParams(query);
const out = (v) => { fs.writeFileSync(stateFile, JSON.stringify(s)); if (v !== undefined) console.log(JSON.stringify(v)); process.exit(0); };
const fail = (m) => { console.error(m); process.exit(1); };
const merged = (onto, sha, parents, msg) => {
  let tree;
  try { tree = git('merge-tree', '--write-tree', onto, sha); } catch { fail('409 conflict'); }
  return git('-c', 'user.name=t', '-c', 'user.email=t@example.test', 'commit-tree', tree, ...parents.flatMap((p) => ['-p', p]), '-m', msg);
};
let m;
if (path === 'pulls') out(s.pulls.filter((p) => p.open).map((p) => ({ number: p.number, title: 'T-1: x', body: '', draft: false, base: { ref: 'main' }, head: { sha: git('rev-parse', 'pr' + p.number), ref: 'pr' + p.number, repo: { full_name: 'coleseph/autopilot' } }, labels: p.labels === false ? [] : [{ name: 'merge-queue' }] })));
if ((m = /^issues\/(\d+)\/events$/.exec(path))) out(s.pulls.find((x) => x.number === Number(m[1])).unlabelled ? [{ event: 'labeled', label: { name: 'merge-queue' } }] : [{ event: 'renamed' }]);
if ((m = /^issues\/(\d+)\/labels$/.exec(path))) { s.pulls.find((x) => x.number === Number(m[1])).labels = field('labels[]'); out([]); }
if ((m = /^issues\/(\d+)\/comments$/.exec(path))) {
  const p = s.pulls.find((x) => x.number === Number(m[1]));
  if (verb === 'POST') p.comments.push(field('body'));
  out(verb === 'POST' ? { id: 1 } : p.comments.map((body) => ({ body, created_at: '2026-01-01T00:00:00Z', author_association: body.startsWith('Watchdog') ? 'OWNER' : 'NONE' })));
}
if (/^pulls\/\d+\/reviews$/.test(path)) out([]);
if (/^commits\/\w+\/check-runs$/.test(path)) out({ check_runs: ['github-actions', 'github-advanced-security'].map((slug, id) => ({ id, name: q.get('check_name'), status: 'completed', conclusion: 'success', app: { slug }, details_url: null })) });
if ((m = /^actions\/workflows\/(.+)\/runs$/.exec(path))) {
  if (q.get('branch') === 'main') out({ workflow_runs: [{ conclusion: 'success' }] });
  out({ workflow_runs: s.runs.filter((r) => r.workflow === m[1] && r.sha === q.get('head_sha')) });
}
if ((m = /^actions\/workflows\/(.+)\/dispatches$/.exec(path))) {
  s.runs.push({ id: s.runs.length + 1, workflow: m[1], pull: field('inputs[pull]'), sha: git('rev-parse', field('ref')), status: 'queued', conclusion: null });
  out();
}
if ((m = /^actions\/runs\/(\d+)\/cancel$/.exec(path))) { Object.assign(s.runs[Number(m[1]) - 1], { status: 'completed', conclusion: 'cancelled' }); out({}); }
if (path === 'git/refs') { git('update-ref', field('ref'), field('sha')); out({}); }
if (path.startsWith('git/refs/heads/')) { git('update-ref', '-d', path.slice(4)); out(); }
if (path === 'merges') {
  const onto = git('rev-parse', field('base'));
  const sha = merged(onto, field('head'), [onto, field('head')], field('commit_message'));
  git('update-ref', 'refs/heads/' + field('base'), sha);
  out({ sha });
}
if ((m = /^pulls\/(\d+)\/merge$/.exec(path))) {
  const main = git('rev-parse', 'main');
  // Only the App's token may change workflow files.
  if (process.env.GITHUB_ACTIONS === 'true' && process.env.GH_TOKEN !== 'app' && git('diff', '--name-only', main + '...' + field('sha')).includes('.github/workflows/')) fail('403');
  if (s.pulls.find((p) => p.number === Number(m[1])).open === false) fail('405 already merged');
  git('update-ref', 'refs/heads/main', merged(main, field('sha'), [main], 'landed #' + m[1]));
  s.pulls.find((p) => p.number === Number(m[1])).open = false;
  if (s.loseAnswers) { fs.writeFileSync(stateFile, JSON.stringify(s)); fail('502'); }
  out({ merged: true });
}
if ((m = /^pulls\/(\d+)$/.exec(path))) out({ merged: !s.pulls.find((p) => p.number === Number(m[1])).open });
fail('unexpected call: ' + verb + ' ' + url);
`;

// Each test starts dozens of git processes, which can pass 5 s on a busy runner.
describe('pnpm merge:next', { timeout: 60_000 }, () => {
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
  const save = (): void => {
    git('add', '-A');
    git('commit', '-qm', 'x');
  };
  interface State {
    pulls: {
      number: number;
      open: boolean;
      comments: string[];
      labels?: string | false;
      unlabelled?: boolean;
    }[];
    runs: {
      workflow: string;
      pull?: string;
      sha: string;
      status: string;
      conclusion: string | null;
    }[];
  }
  const read = (): State => JSON.parse(readFileSync(state, 'utf8')) as State;
  /** Opens a pull request from main that writes one file. */
  const open = (number: number, path: string, text = `${number}\n`): void => {
    git('checkout', '-qB', `pr${number}`, 'main');
    put(path, text);
    save();
    git('push', '-q', '-f', 'origin', `pr${number}`);
    git('checkout', '-q', 'main');
    const s = read();
    s.pulls.push({ number, open: true, comments: [] });
    writeFileSync(state, JSON.stringify(s));
  };
  const finish = (conclusion: (workflow: string) => string): void => {
    const s = read();
    for (const r of s.runs.filter((x) => x.status !== 'completed'))
      Object.assign(r, { status: 'completed', conclusion: conclusion(r.workflow) });
    writeFileSync(state, JSON.stringify(s));
  };
  const next = (env: Readonly<Record<string, string>> = {}): string => {
    const r = spawnSync(
      process.execPath,
      [
        '--experimental-strip-types',
        '--no-warnings',
        fileURLToPath(new URL('queue.ts', import.meta.url)),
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
          GITHUB_ACTIONS: '',
          GITHUB_STEP_SUMMARY: join(root, 'summary.md'),
          MERGE_RETRY_SECONDS: '0',
          ...env,
        },
      },
    );

    expect(r.status, r.stderr).toBe(0);
    return r.stdout;
  };
  const landed = (): string[] => {
    git('fetch', '-q', 'origin');
    return git('log', '--reverse', '--format=%s', 'main..origin/main')
      .split('\n')
      .filter((l) => l !== '');
  };
  const train = (): string => git('ls-remote', 'origin', 'refs/heads/merge-train');

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'train-'));
    mkdirSync(join(root, 'bin'));
    writeFileSync(join(root, 'bin/gh'), GH);
    chmodSync(join(root, 'bin/gh'), 0o755);
    state = join(root, 'state.json');
    writeFileSync(state, JSON.stringify({ pulls: [], runs: [] }));
    dir = join(root, 'repo');
    mkdirSync(dir);
    git('init', '-q', '-b', 'main');
    git('config', 'user.email', 't@example.test');
    git('config', 'user.name', 't');
    for (const w of ['apps/web', 'packages/contracts'])
      put(`${w}/package.json`, JSON.stringify({ name: `@autopilot/${w.split('/')[1] ?? ''}` }));
    put('apps/web/a.ts', 'a\n');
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

  it('lands the first alone and the ones it overlaps with in one tested train', () => {
    open(2, 'apps/web/two.ts');
    open(4, 'apps/web/four.ts');
    open(6, 'apps/web/six.ts');
    next();
    expect(landed()).toEqual(['landed #2']);
    expect(read().runs.map((r) => r.workflow)).toEqual(['ci.yml', 'codeql.yml']);

    next();
    expect(landed()).toEqual(['landed #2']);

    finish(() => 'success');
    next();
    expect(landed()).toEqual(['landed #2', 'landed #4', 'landed #6']);
    expect(train()).toBe('');
  });

  it('finds the one that breaks the train and lands the rest', () => {
    for (const n of [2, 4, 6]) open(n, `apps/web/n${n}.ts`);
    next();
    const breaks = (): void => {
      // #6 fails whatever it rides with.
      const files = git('ls-tree', '-r', '--name-only', 'origin/merge-train');
      finish((w) => (w === 'ci.yml' && files.includes('n6.ts') ? 'failure' : 'success'));
    };
    for (let i = 0; i < 4; i += 1) {
      git('fetch', '-q', '--prune', 'origin');
      if (train() !== '') breaks();
      next();
    }
    expect(landed()).toEqual(['landed #2', 'landed #4']);
    expect(train()).toBe('');
    const six = read().pulls.find((p) => p.number === 6);
    expect(six?.comments).toHaveLength(1);
    expect(six?.comments[0]).toContain('fails on top of the current main');
  });

  it('goes on when a merge went through but its answer was lost', () => {
    open(2, 'apps/web/two.ts');
    writeFileSync(state, JSON.stringify({ ...read(), loseAnswers: true }));
    expect(next()).toContain('merge queue: 1 landed');
    expect(landed()).toEqual(['landed #2']);
  });

  it('leaves a conflicting one off the train and tells it once main has the other', () => {
    open(2, 'apps/web/two.ts');
    open(4, 'apps/web/a.ts', 'four\n');
    open(6, 'apps/web/a.ts', 'six\n');
    next();
    finish(() => 'success');
    next();
    next();
    expect(landed()).toEqual(['landed #2', 'landed #4']);
    expect(read().pulls.find((p) => p.number === 6)?.comments[0]).toContain('conflicts with main');
  });

  const APP = { GITHUB_ACTIONS: 'true', GH_TOKEN: 'workflow', MERGE_TOKEN: 'app' };
  const change = (number: number, to: Partial<State['pulls'][number]>): void => {
    const s = read();
    Object.assign(s.pulls.find((p) => p.number === number) ?? {}, to);
    writeFileSync(state, JSON.stringify(s));
  };
  const approval = (number: number): string =>
    `Watchdog Opus review: APPROVED at ${git('rev-parse', `pr${number}`)}\n\nTest changes: approved`;

  it('lands a workflow change with the App, and leaves it to a session without', () => {
    open(2, '.github/workflows/x.yml');
    change(2, { comments: [approval(2)] });
    expect(next({ ...APP, MERGE_TOKEN: '' })).toContain('from a session');
    expect(landed()).toEqual([]);

    next(APP);
    expect(landed()).toEqual(['landed #2']);
    // The App's push to main starts those by itself.
    expect(read().runs).toEqual([]);
  });

  it('has a conflict prepared by the workflow, once it is approved and until that stops', () => {
    open(2, 'infra/a.ts', 'two\n');
    git('checkout', '-q', 'main');
    put('infra/a.ts', 'main\n');
    save();
    git('push', '-q', 'origin', 'main');
    expect(next(APP)).toContain('and it conflicts with main');
    expect(read().runs).toEqual([]);

    change(2, { comments: [approval(2)] });
    next(APP);
    expect(read().runs).toMatchObject([{ workflow: 'merge-prep.yml', pull: '2' }]);

    const head = git('rev-parse', 'pr2');
    change(2, { comments: [approval(2), `<!-- merge-prep stopped ${head} -->`] });
    expect(next(APP)).toContain('needs a decision');
    expect(read().runs).toHaveLength(1);
  });

  it('voids an approval when only the lockfile changed after it, and not when main did', () => {
    git('checkout', '-q', 'main');
    put('pnpm-lock.yaml', 'a\nb\nc\nd\ne\n');
    save();
    git('push', '-q', 'origin', 'main');
    open(2, 'pnpm-lock.yaml', 'a\nb\nc\nd\ne\nintegrity: mine\n');
    change(2, { comments: [approval(2)], labels: false });

    // Main changes the lockfile too, and prep takes that in.
    put('pnpm-lock.yaml', 'theirs\nb\nc\nd\ne\n');
    save();
    git('push', '-q', 'origin', 'main');
    git('checkout', '-q', 'pr2');
    git('merge', '-q', 'main', '-m', 'take main');
    const taken = git('rev-parse', 'HEAD');
    put('pnpm-lock.yaml', 'theirs\nb\nc\nd\ne\nintegrity: other\n');
    save();
    git('push', '-q', 'origin', 'pr2');
    git('checkout', '-q', 'main');
    expect(next(APP)).toContain('merge queue: 0 landed');
    expect(read().pulls[0]?.labels).toBe(false);

    git('push', '-q', '-f', 'origin', `${taken}:refs/heads/pr2`);
    expect(next(APP)).toContain('#2 approved, so it joins the queue');
  });

  it('queues an approved pull request, but not one whose label was taken off', () => {
    for (const n of [2, 4, 6]) open(n, `apps/web/n${n}.ts`);
    change(2, { labels: false });
    change(4, { labels: false, comments: [approval(4)] });
    change(6, { labels: false, unlabelled: true, comments: [approval(6)] });
    next(APP);
    expect(landed()).toEqual(['landed #4']);
    expect(read().pulls.map((p) => p.labels)).toEqual([false, 'merge-queue', false]);
  });

  it('tests again when a pull request on the train is pushed to', () => {
    for (const n of [2, 4, 6]) open(n, `apps/web/n${n}.ts`);
    next();
    finish(() => 'success');
    git('checkout', '-q', 'pr6');
    put('apps/web/n6.ts', 'edited\n');
    save();
    git('push', '-q', 'origin', 'pr6');
    git('checkout', '-q', 'main');
    next();
    expect(landed()).toEqual(['landed #2']);
    finish(() => 'success');
    next();
    expect(landed()).toEqual(['landed #2', 'landed #4', 'landed #6']);
  });
});
