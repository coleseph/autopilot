/** T-809: the half of merge-prep.yml that holds the token, on throwaway repositories. */
import { execFileSync, spawnSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { prepStopped } from './publish.ts';

const A = 'a'.repeat(40);

describe('prepStopped', () => {
  it('gives up at once on a decision, and on the third failure', () => {
    const failed = `<!-- merge-prep failed ${A} -->`;
    expect(prepStopped([], A)).toBe(false);
    expect(prepStopped([`<!-- merge-prep stopped ${A} -->\nx`], A)).toBe(true);
    expect(prepStopped([`<!-- merge-prep stopped ${'b'.repeat(40)} -->`], A)).toBe(false);
    expect(prepStopped([failed, failed], A)).toBe(false);
    expect(prepStopped([failed, failed, failed], A)).toBe(true);
  });
});

// Answers the pull request from a file and keeps the comments in another.
const GH = String.raw`#!/usr/bin/env node
const fs = require('node:fs');
const args = process.argv.slice(2);
if (/pulls\/\d+$/.test(args[1])) console.log(fs.readFileSync(process.env.FAKE_PULL, 'utf8'));
else if (/issues\/\d+\/comments$/.test(args[1])) {
  fs.appendFileSync(process.env.FAKE_COMMENTS, args.find((a) => a.startsWith('body=')));
  console.log('{"id":1}');
} else process.exit(1);
`;

describe('publish', { timeout: 60_000 }, () => {
  let root: string;
  let dir: string;
  let out: string;
  let head: string;
  const git = (...args: string[]): string =>
    execFileSync('git', args, {
      cwd: dir,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
  const commit = (path: string): string => {
    writeFileSync(join(dir, path), path);
    git('add', '-A');
    git('commit', '-qm', path);
    return git('rev-parse', 'HEAD');
  };
  const pull = (repo = 'coleseph/autopilot', ref = 'pr'): void => {
    writeFileSync(
      join(root, 'pull.json'),
      JSON.stringify({
        ...{ number: 2, title: 'x', body: null, draft: false, labels: [], base: { ref: 'main' } },
        head: {
          sha: git('ls-remote', 'origin', 'refs/heads/pr').slice(0, 40),
          ref,
          repo: { full_name: repo },
        },
      }),
    );
  };
  const publish = (sha = head, token = 'app'): { status: number | null; text: string } => {
    const r = spawnSync(
      process.execPath,
      [
        ...['--experimental-strip-types', '--no-warnings'],
        ...[fileURLToPath(new URL('publish.ts', import.meta.url)), '2', sha, out],
      ],
      {
        cwd: dir,
        encoding: 'utf8',
        env: {
          ...process.env,
          PATH: `${root}/bin:${process.env['PATH'] ?? ''}`,
          FAKE_PULL: join(root, 'pull.json'),
          FAKE_COMMENTS: join(root, 'comments'),
          GITHUB_REPOSITORY: 'coleseph/autopilot',
          MERGE_TOKEN: token,
        },
      },
    );
    return { status: r.status, text: r.stdout + r.stderr };
  };
  const remote = (): string => git('ls-remote', 'origin', 'refs/heads/pr').slice(0, 40);
  const comments = (): string =>
    existsSync(join(root, 'comments')) ? readFileSync(join(root, 'comments'), 'utf8') : '';
  /** What the first job leaves behind: the branch name inside the bundle is fixed. */
  const bundle = (): void => {
    git('branch', '-qf', 'merge-prep-work');
    git('bundle', 'create', join(out, 'branch.bundle'), 'merge-prep-work', '^main');
    git('branch', '-qD', 'merge-prep-work');
  };

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'publish-'));
    dir = join(root, 'repo');
    out = join(root, 'out');
    for (const d of ['bin', 'repo', 'out']) mkdirSync(join(root, d));
    writeFileSync(join(root, 'bin/gh'), GH);
    chmodSync(join(root, 'bin/gh'), 0o755);
    execFileSync('git', ['init', '-q', '--bare', join(root, 'remote.git')]);
    git('init', '-q', '-b', 'main');
    git('config', 'user.email', 't@example.test');
    git('config', 'user.name', 't');
    git('remote', 'add', 'origin', join(root, 'remote.git'));
    commit('base');
    git('checkout', '-qb', 'pr');
    head = commit('mine');
    git('push', '-q', 'origin', 'main', 'pr');
    pull();
  });
  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  it('pushes what was prepared on top of the branch', () => {
    const done = commit('prepared');
    bundle();
    git('checkout', '-q', 'main');
    expect(publish()).toMatchObject({ status: 0 });
    expect(remote()).toBe(done);
    expect(comments()).toBe('');
  });

  it('refuses a result that does not contain the branch, and any push without the App', () => {
    git('checkout', '-qB', 'other', 'main');
    commit('elsewhere');
    bundle();
    expect(publish().status).not.toBe(0);
    expect(publish(head, '')).toMatchObject({ status: 1 });
    expect(remote()).toBe(head);
  });

  it('leaves a branch alone that moved on, a fork, and main', () => {
    commit('prepared');
    bundle();
    expect(publish(A)).toMatchObject({ status: 0 });
    pull('someone/autopilot');
    expect(publish().status).toBe(1);
    pull('coleseph/autopilot', 'main');
    expect(publish().status).toBe(1);
    expect(remote()).toBe(head);
  });

  it('reports a conflict with its files, and a job that left nothing', () => {
    writeFileSync(join(out, 'stopped.txt'), 'resolve these:\nsrc.txt\n```\n@someone');
    expect(publish()).toMatchObject({ status: 0 });
    expect(comments()).toContain(`<!-- merge-prep stopped ${head} -->`);
    expect(comments()).toContain('src.txt');
    expect(comments().match(/```/gu)).toHaveLength(2);

    rmSync(join(out, 'stopped.txt'));
    publish();
    expect(comments()).toContain(`<!-- merge-prep failed ${head} -->`);
  });
});
