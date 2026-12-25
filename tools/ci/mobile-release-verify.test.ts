/**
 * T-939, AC 1: a build from a branch, a lightweight tag, a tag that names another commit, or a
 * commit whose ci-ok is not green never gets past the verify job, so it can never reach signing.
 * Runs the real script against a throwaway git repository with a stand-in `gh` on PATH.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const SCRIPT = resolve(import.meta.dirname, 'mobile-release-verify.sh');

let root: string;
let work: string;
let bin: string;
let onMain: string;
let offMain: string;

function git(...args: string[]): string {
  return execFileSync('git', ['-c', 'push.negotiate=false', ...args], {
    cwd: work,
    encoding: 'utf8',
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: 't',
      GIT_AUTHOR_EMAIL: 't@example.test',
      GIT_COMMITTER_NAME: 't',
      GIT_COMMITTER_EMAIL: 't@example.test',
    },
  }).trim();
}

/** A check-runs response: each run is [app slug, conclusion]. */
const checks = (...runs: [string, string][]): string =>
  JSON.stringify({
    total_count: runs.length,
    check_runs: runs.map(([slug, conclusion]) => ({ name: 'ci-ok', conclusion, app: { slug } })),
  });
const GREEN = checks(['github-actions', 'success']);

function verify(args: string[], ciOk: string) {
  const env: Record<string, string | undefined> = {
    ...process.env,
    PATH: `${bin}:${process.env['PATH'] ?? ''}`,
    REPO: 'owner/repo',
    GH_TOKEN: 'unused',
    MOCK_CI_OK: ciOk,
  };
  for (const k of Object.keys(env)) if (k.startsWith('VITEST')) Reflect.deleteProperty(env, k);
  const r = spawnSync('bash', [SCRIPT, ...args], { cwd: work, encoding: 'utf8', env });
  return { code: r.status, out: r.stdout, err: r.stderr };
}

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), 'mobile-release-'));
  const origin = join(root, 'origin.git');
  work = join(root, 'work');
  bin = join(root, 'bin');
  execFileSync('git', ['init', '-q', '--bare', '-b', 'main', origin]);
  execFileSync('git', ['init', '-q', '-b', 'main', work]);
  git('remote', 'add', 'origin', origin);
  writeFileSync(join(work, 'a.txt'), 'a\n');
  git('add', 'a.txt');
  git('commit', '-q', '-m', 'on main');
  git('push', '-q', 'origin', 'main');
  onMain = git('rev-parse', 'HEAD');
  git('checkout', '-q', '-b', 'feature');
  writeFileSync(join(work, 'b.txt'), 'b\n');
  git('add', 'b.txt');
  git('commit', '-q', '-m', 'on a branch');
  offMain = git('rev-parse', 'HEAD');
  git('fetch', '-q', 'origin');
  git('tag', '-a', 'mobile-v1.4.2+3', onMain, '-m', 'release');
  git('tag', '-a', 'mobile-v1.4.2+4', offMain, '-m', 'from a branch');
  git('tag', 'mobile-v1.4.2+5', onMain);
  // `gh api` prints the check-runs response it is given, or fails when told to.
  execFileSync('mkdir', ['-p', bin]);
  writeFileSync(
    join(bin, 'gh'),
    '#!/usr/bin/env bash\nif [ "$MOCK_CI_OK" = "error" ]; then exit 1; fi\necho "$MOCK_CI_OK"\n',
  );
  chmodSync(join(bin, 'gh'), 0o755);
});

afterAll(() => {
  rmSync(root, { recursive: true, force: true });
});

describe('mobile release verify job (T-939, AC 1)', () => {
  it('passes an annotated tag on main with a green ci-ok, and prints the version and build number', () => {
    const r = verify(['mobile-v1.4.2+3', onMain], GREEN);
    expect(r.err).toBe('');
    expect(r.code).toBe(0);
    expect(r.out).toBe('APP_VERSION=1.4.2\nAPP_BUILD_NUMBER=1040203\n');
  });

  it('refuses a tag on a commit that is not on main', () => {
    const r = verify(['mobile-v1.4.2+4', offMain], GREEN);
    expect(r.code).not.toBe(0);
    expect(r.err).toContain('is not on origin/main');
  });

  it('refuses when ci-ok on the commit is not green, or cannot be read', () => {
    const failed = checks(['github-actions', 'failure'], ['github-actions', 'cancelled']);
    for (const ciOk of [checks(), failed, '', 'error', 'null', 'not json']) {
      const r = verify(['mobile-v1.4.2+3', onMain], ciOk);
      expect(r.code, `ci-ok ${ciOk}`).not.toBe(0);
      expect(r.out).toBe('');
    }
  });

  it('counts only the ci-ok that GitHub Actions ran, not a same-named check from another app', () => {
    const impostor = checks(['some-other-app', 'success'], ['github-actions', 'failure']);
    const r = verify(['mobile-v1.4.2+3', onMain], impostor);
    expect(r.code).not.toBe(0);
    expect(r.err).toContain('ci-ok did not succeed');
    const both = checks(['some-other-app', 'failure'], ['github-actions', 'success']);
    expect(verify(['mobile-v1.4.2+3', onMain], both).code).toBe(0);
  });

  it('refuses a lightweight tag, a tag naming another commit, and a branch name', () => {
    expect(verify(['mobile-v1.4.2+5', onMain], GREEN).err).toContain('is not an annotated tag');
    expect(verify(['mobile-v1.4.2+3', offMain], GREEN).err).toContain('does not point at');
    expect(verify(['feature', offMain], GREEN).err).toContain('is not a release tag');
    expect(verify(['mobile-v1.4.2+3', 'HEAD'], GREEN).err).toContain('full sha');
    expect(verify([], GREEN).code).not.toBe(0);
  });

  it('the dry run releases the synthetic 0.0.0+1 without looking at tags', () => {
    const r = verify(['--dry-run'], 'error');
    expect(r.code).toBe(0);
    expect(r.out).toBe('APP_VERSION=0.0.0\nAPP_BUILD_NUMBER=1\n');
  });
});
