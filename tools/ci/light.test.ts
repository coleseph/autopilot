/** T-887: which runs of `ci` may leave jobs out because only design documents changed. */
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

const SCRIPT = fileURLToPath(new URL('light.sh', import.meta.url));

describe('light.sh (T-887 AC 1, 4)', { timeout: 30_000 }, () => {
  let root: string;
  let dir: string;
  const git = (...args: string[]): string =>
    execFileSync('git', args, {
      cwd: dir,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
  const commit = (...paths: string[]): string => {
    for (const path of paths) {
      mkdirSync(dirname(join(dir, path)), { recursive: true });
      writeFileSync(join(dir, path), `${Math.random()}\n`);
    }
    git('add', '-A');
    git('commit', '-qm', 'x');
    return git('rev-parse', 'HEAD');
  };
  /** `main` and `trains`: commits whose run passed. `gh: 1` stands for an API that does not answer. */
  const light = (
    args: readonly string[],
    s: { main?: readonly string[]; trains?: readonly string[]; gh?: number } = {},
  ): string => {
    writeFileSync(
      join(root, 'bin/gh'),
      `#!/usr/bin/env bash
[ "${s.gh ?? 0}" = 0 ] || exit 1
case "$2" in
  *branch=main*) printf '%s\\n' ${(s.main ?? []).join(' ')};;
  *branch=merge-train*) printf '%s\\n' ${(s.trains ?? []).join(' ')};;
  *git/commits/*) git rev-parse "$(basename "$2")^{tree}";;
esac`,
    );
    chmodSync(join(root, 'bin/gh'), 0o755);
    return spawnSync('bash', [SCRIPT, ...args], {
      cwd: dir,
      encoding: 'utf8',
      env: {
        ...process.env,
        PATH: `${root}/bin:${process.env['PATH'] ?? ''}`,
        GITHUB_REPOSITORY: 'o/r',
      },
    }).stdout.trim();
  };

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'light-'));
    dir = join(root, 'repo');
    mkdirSync(dir);
    mkdirSync(join(root, 'bin'));
    git('init', '-q', '-b', 'main');
    git('config', 'user.email', 't@example.test');
    git('config', 'user.name', 't');
    commit('a.ts', 'docs/design/T-1.md');
  });
  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  /** A pull request that changes these files, checked out as GitHub merges it. */
  const pull = (change: () => void): string => {
    git('checkout', '-qb', 'work');
    change();
    git('checkout', '-q', 'main');
    git('merge', '-q', '--no-ff', 'work', '-m', 'merge');
    return light(['pull', 'HEAD^1']);
  };

  it('lets design documents off, new, edited or deleted', () => {
    expect(
      pull(() => {
        commit('docs/design/T-2.md', 'docs/design/T-1.md');
        git('rm', '-q', 'docs/design/T-1.md');
        git('commit', '-qm', 'x');
      }),
    ).toBe('light=true');
  });
  it.each([
    ['one other file beside them', ['docs/design/T-2.md', 'a.ts']],
    ['other documents, which tests read', ['docs/plan/08_IMPLEMENTATION_ROADMAP.md']],
    ['a file of another kind in that folder', ['docs/design/T-2.md', 'docs/design/run.ts']],
    ['a folder below it', ['docs/design/x/T-2.md']],
    ['a name that only looks like one', ['x/docs/design/T-2.md']],
  ])('runs everything for %s', (_name, paths) => {
    expect(pull(() => commit(...paths))).toBe('light=false');
  });
  it('sees code that was moved into the folder', () => {
    expect(
      pull(() => {
        git('mv', 'a.ts', 'docs/design/a.md');
        git('commit', '-qm', 'x');
      }),
    ).toBe('light=false');
  });

  it('lets main off for design documents on top of files that passed', () => {
    const passed = commit('b.ts');
    commit('docs/design/T-2.md');
    expect(light(['main'], { main: [passed] })).toBe('light=true');
    expect(light(['main'], { trains: [passed] })).toBe('light=true');
    commit('docs/design/T-3.md');
    expect(light(['main'], { main: [passed] })).toBe('light=true');
  });
  it('runs everything on main when what lies below was never seen to pass', () => {
    const passed = commit('b.ts');
    commit('c.ts');
    commit('docs/design/T-2.md');
    expect(light(['main'], { main: [passed] })).toBe('light=false');
    expect(light(['main'])).toBe('light=false');
  });
  it('runs everything when it cannot tell', () => {
    const passed = commit('b.ts');
    commit('docs/design/T-2.md');
    expect(light(['main'], { main: [passed], gh: 1 })).toBe('light=false');
    expect(light([])).toBe('light=false');
    expect(light(['pull', 'no-such-commit'])).toBe('light=false');
  });
});
