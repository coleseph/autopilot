/** T-887: when a branch only took main, and when its earlier result counts. */
import { execFileSync, spawnSync } from 'node:child_process';
import {
  chmodSync,
  cpSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { sameChangeBefore } from './took-main.ts';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));

describe('a branch that only took main (T-887 AC 2, 4)', { timeout: 60_000 }, () => {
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
  const takeMain = (path: string): string => {
    git('checkout', '-q', 'main');
    commit(path, `${path}\n`);
    git('checkout', '-q', 'work');
    git('merge', '-q', 'main', '-m', 'take main');
    return git('rev-parse', 'HEAD');
  };

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'took-main-'));
    dir = join(root, 'repo');
    mkdirSync(dir);
    git('init', '-q', '-b', 'main');
    git('config', 'user.email', 't@example.test');
    git('config', 'user.name', 't');
    commit('a.ts', 'one\n');
    git('checkout', '-qb', 'work');
  });
  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  it('finds the head from before it took main, however often it did', () => {
    const first = commit('b.ts', 'mine\n');
    expect(sameChangeBefore('main', first, undefined, dir)).toBeUndefined();
    const second = takeMain('c.ts');
    expect(sameChangeBefore('main', second, undefined, dir)).toBe(first);
    const third = takeMain('d.ts');
    expect(sameChangeBefore('main', third, undefined, dir)).toBe(second);
    // The one in between never passed.
    expect(sameChangeBefore('main', third, (sha) => sha === first, dir)).toBe(first);
    expect(sameChangeBefore('main', third, () => false, dir)).toBeUndefined();
  });
  it('is not fooled by a change of its own, before, in or after the merge', () => {
    commit('b.ts', 'mine\n');
    takeMain('c.ts');
    const edited = commit('b.ts', 'mine, edited\n');
    expect(sameChangeBefore('main', edited, undefined, dir)).toBeUndefined();

    git('checkout', '-q', 'main');
    commit('d.ts', 'main\n');
    git('checkout', '-q', 'work');
    git('merge', '-q', '--no-commit', 'main');
    writeFileSync(join(dir, 'b.ts'), 'slipped into the merge\n');
    git('commit', '-qam', 'take main');
    expect(sameChangeBefore('main', 'HEAD', undefined, dir)).toBeUndefined();
  });

  /** Runs light.sh as ci.yml does: on the merge of the branch into main, with main's copy of the script. */
  const asked = (
    passed: readonly string[],
    opts: { gh?: number; script?: boolean } = {},
  ): string => {
    git('checkout', '-q', 'main');
    if (opts.script !== false) {
      for (const d of ['tools/merge', 'tools/ci'])
        cpSync(join(ROOT, d), join(dir, d), { recursive: true });
      git('add', 'tools');
      git('commit', '-qm', 'tools');
    }
    symlinkSync(join(ROOT, 'node_modules'), join(dir, 'node_modules'));
    const head = git('rev-parse', 'work');
    git('merge', '-q', '--no-ff', 'work', '-m', 'as GitHub merges it');
    mkdirSync(join(root, 'bin'));
    writeFileSync(
      join(root, 'bin/gh'),
      `#!/usr/bin/env bash
sha=$(cut -d/ -f5 <<< "$2"); [ "${opts.gh ?? 0}" = 0 ] || exit 1
case " ${passed.join(' ')} " in *" $sha "*) c=success;; *) c=failure;; esac
echo '{"check_runs":[{"id":1,"name":"ci-ok","status":"completed","conclusion":"'$c'","app":{"slug":"github-actions"},"details_url":null}]}'`,
    );
    chmodSync(join(root, 'bin/gh'), 0o755);
    const light = (...args: string[]): string =>
      spawnSync('bash', [join(ROOT, 'tools/ci/light.sh'), ...args], {
        cwd: dir,
        encoding: 'utf8',
        env: {
          ...process.env,
          PATH: `${root}/bin:${process.env['PATH'] ?? ''}`,
          GITHUB_REPOSITORY: 'o/r',
        },
      }).stdout.trim();
    const first = light('pull', 'HEAD^1');
    if (first !== 'ask=true') return first;
    const base = git('rev-parse', 'HEAD^1');
    // It answers only from main's own files.
    expect(light('took-main', base, head)).toBe('light=false');
    git('checkout', '-q', '--detach', base);
    return light('took-main', base, head);
  };

  it('lets the run off when ci-ok passed on the earlier head, and only then', () => {
    const first = commit('b.ts', 'mine\n');
    takeMain('c.ts');
    // Whoever took main, it was not the queue with a train that passed (handed-over.ts).
    expect(asked([first])).toBe('light=true\nhanded=false');
  });
  it('runs everything when the earlier head did not pass', () => {
    commit('b.ts', 'mine\n');
    takeMain('c.ts');
    expect(asked([])).toBe('light=false');
  });
  it('runs everything when GitHub does not answer, or main has no such script yet', () => {
    const first = commit('b.ts', 'mine\n');
    takeMain('c.ts');
    expect(asked([first], { gh: 1 })).toBe('light=false');
  });
  it('runs everything when main has no such script yet', () => {
    const first = commit('b.ts', 'mine\n');
    takeMain('c.ts');
    expect(asked([first], { script: false })).toBe('light=false');
  });
  it('runs everything on a branch that never took main', () => {
    const first = commit('b.ts', 'mine\n');
    expect(asked([first])).toBe('light=false');
  });
});
