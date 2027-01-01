/** T-887: when the queue's own hand-over commit may leave out what the train ran. */
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { isGate } from './test-lock.ts';

const SCRIPT = fileURLToPath(new URL('handed-over.ts', import.meta.url));

describe('a car that the queue handed over (T-887)', { timeout: 60_000 }, () => {
  let root: string;
  let dir: string;
  const git = (...args: string[]): string =>
    execFileSync('git', args, {
      cwd: dir,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
  const commit = (path: string, text: string): string => {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), text);
    git('add', '--', path);
    git('commit', '-qm', path);
    return git('rev-parse', 'HEAD');
  };
  const tree = (ref: string): string => git('rev-parse', `${ref}^{tree}`);
  const make = (files: string, message: string, ...parents: string[]): string =>
    git('commit-tree', tree(files), ...parents.flatMap((p) => ['-p', p]), '-m', message);

  /** The cars' own commits, main after the first one landed, and the train's head. */
  let cars: string[];
  let main: string;
  let train: string;

  /** Three pull requests on one train that passed; the first has landed. `third` is what the last changes. */
  const depart = (third = 'c.ts', text = '2\n'): void => {
    const start = git('rev-parse', 'main');
    cars = ['a.ts', 'b.ts', third].map((path, i) => {
      git('checkout', '-q', '--detach', start);
      return commit(path, i === 2 ? text : `${String(i)}\n`);
    });
    git('checkout', '-q', '--detach', start);
    const states = cars.map((sha, i) => {
      git('merge', '-q', '--no-ff', sha, '-m', `merge-train: #${String(i + 1)} at ${sha}`);
      return git('rev-parse', 'HEAD');
    });
    train = states[2] ?? '';
    main = make(states[0] ?? '', 'first (#1)', start);
    git('update-ref', 'refs/remotes/origin/main', main);
    git('update-ref', 'refs/remotes/origin/merge-train', train);
  };
  /** The second car with main in it, as follow.ts makes it. */
  const handover = (files = `${train}~1`, car = cars[1] ?? '', onto = main): string =>
    make(files, 'merge-train: take main, with the files the train tested', car, onto);

  /** What the script says. `red` names a workflow whose run on the train did not pass. */
  const asked = (head: string, opts: { red?: string; base?: string; gh?: number } = {}): string => {
    writeFileSync(
      join(root, 'bin/gh'),
      `#!/usr/bin/env bash
[ "${String(opts.gh ?? 0)}" = 0 ] || exit 1
case "$2" in
  *workflows/${opts.red ?? 'none'}/*) c=failure;;
  *head_sha=${train}*) c=success;;
  *) c=failure;;
esac
echo '{"workflow_runs":[{"id":1,"status":"completed","conclusion":"'$c'"}]}'`,
    );
    chmodSync(join(root, 'bin/gh'), 0o755);
    const args = [SCRIPT, '--base', opts.base ?? main, '--head', head];
    const node = ['--experimental-strip-types', '--no-warnings'];
    return spawnSync(process.execPath, [...node, ...args], {
      cwd: dir,
      encoding: 'utf8',
      env: { ...process.env, PATH: `${root}/bin:${process.env['PATH'] ?? ''}` },
    }).stdout.trim();
  };

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'handed-'));
    dir = join(root, 'repo');
    mkdirSync(join(root, 'bin'));
    mkdirSync(dir);
    git('init', '-q', '-b', 'main');
    git('config', 'user.email', 't@example.test');
    git('config', 'user.name', 't');
    commit('start.ts', 'start\n');
  });
  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  it('lets the next car off with the files of a train that passed', () => {
    depart();
    expect(asked(handover())).toBe('handed=true');
  });

  it('asks for both runs of the train, and for an answer', () => {
    depart();
    for (const red of ['ci.yml', 'codeql.yml'])
      expect(asked(handover(), { red }), red).toBe('handed=false');
    expect(asked(handover(), { gh: 1 })).toBe('handed=false');
  });

  it('is not fooled by other files, another car, another base or a commit on top', () => {
    depart();
    // The files the train ends with are not the files at this place.
    expect(asked(handover(train))).toBe('handed=false');
    // The third car is not next.
    expect(asked(handover(train, cars[2]))).toBe('handed=false');
    // The author pushed since the train left.
    git('checkout', '-q', '--detach', cars[1] ?? '');
    expect(asked(handover(undefined, commit('b.ts', 'edited\n')))).toBe('handed=false');
    // One more commit, with the very same files.
    expect(asked(make(`${train}~1`, 'on top', handover()))).toBe('handed=false');
    expect(asked(handover(), { base: cars[0] ?? '' })).toBe('handed=false');
  });

  it('says no once main holds something else, or the train is gone', () => {
    depart();
    const head = handover();
    git('update-ref', 'refs/remotes/origin/main', make(train, 'something else', main));
    expect(asked(head)).toBe('handed=false');
    git('update-ref', 'refs/remotes/origin/main', main);
    git('update-ref', '-d', 'refs/remotes/origin/merge-train');
    expect(asked(head)).toBe('handed=false');
  });

  it('says no when a car further back changes the rules that the train ran by', () => {
    depart('tools/ci/lint-budget.json');
    expect(asked(handover())).toBe('handed=false');
  });

  it('goes on when a car further back names its own criteria or tightens a limit', () => {
    const limit = 'tools/ci/unused-exports-budget.json';
    for (const [path, before, after, handed] of [
      ['docs/plan/trace-reasons.json', '{}\n', '{ "T-1 AC 1": {} }\n', true],
      [limit, '{ "exports": 9, "types": 9 }\n', '{ "exports": 8, "types": 9 }\n', true],
      [limit, '{ "exports": 9, "types": 9 }\n', '{ "exports": 8, "types": 10 }\n', false],
      [limit, '{ "exports": 9, "types": 9 }\n', 'not json\n', false],
    ] as const) {
      git('checkout', '-q', 'main');
      commit(path, before);
      depart(path, after);
      expect(asked(handover()), after).toBe(`handed=${String(handed)}`);
      git('checkout', '-q', 'main');
      git('rm', '-q', path);
      git('commit', '-qm', 'away');
    }
  });

  it('knows what decides how strict the left out jobs are', () => {
    for (const path of [
      ...['.github/workflows/ci.yml', 'tools/ci/lint.ts', 'tools/plan/trace.py'],
      ...['eslint.config.mjs', 'knip.json', '.dependency-cruiser.cjs', '.prettierrc.json'],
      ...['docs/plan/trace-reasons.json', 'tools/ci/unused-exports-budget.json'],
      ...['package.json', 'apps/web/package.json', 'tsconfig.base.json', 'pnpm-lock.yaml'],
      ...['packages/db/tsconfig.json', '.github/actions/setup/action.yml'],
      ...['.npmrc', 'turbo.json'],
    ])
      expect(isGate(path), path).toBe(true);
    for (const path of ['', 'apps/api/src/app.ts', 'packages/db/migrations/0001_x.sql'])
      expect(isGate(path), path).toBe(false);
  });
});
