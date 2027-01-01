/** T-887: pull requests that pass alone and fail together, in whole queue runs and the real stacking job. */
import { describe, expect, it } from 'vitest';
import {
  M,
  change,
  entries,
  finish,
  git,
  landed,
  next,
  passChecks,
  put,
  save,
  stack,
  starts,
  waiting,
} from './stack-rig.ts';

/** Pushes another commit to an approved pull request, and approves that. */
function amend(number: number, files: Readonly<Record<string, string>>): void {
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
const GATES = 'packages/db/src/definer-gates.int.test.ts';
const list = (...gates: string[]): string =>
  `export const DEFINER_GATES = [\n${gates.map((g) => `  '${g}',\n`).join('')}] as const;\n`;
const definer = (name: string, ...pins: string[]): string =>
  `CREATE FUNCTION ${name}() RETURNS void LANGUAGE sql SECURITY DEFINER ${pins
    .map((g) => `SET ${g} = ''`)
    .join(' ')} AS $$ SELECT 1 $$;\n`;
const pinOnAll = (gate: string): string =>
  `DO $$ BEGIN EXECUTE format('ALTER FUNCTION %s SET ${gate} = ''''', r.fn); END $$;\n`;

describe('pull requests that pass alone and fail together', { timeout: 240_000 }, () => {
  it('put the one that adds a gate last, so that it pins the functions of the others', () => {
    waiting('users', 'jobs');
    amend(2, { [GATES]: list('app.door'), [`${M}/0001_users.sql`]: pinOnAll('app.door') });
    amend(4, { [`${M}/0001_jobs.sql`]: definer('job') });
    next();
    expect(stack()).toContain('train: #4, #2');
    git('fetch', '-q', 'origin');
    expect(entries('origin/merge-train').map((e) => e.tag)).toEqual([
      ...['0000_first', '0001_jobs', '0002_users'],
    ]);
    next();
    finish('success');
    next();
    expect(landed()).toEqual(['landed #4']);
    passChecks(2);
    next();
    expect(landed()).toEqual(['landed #4', 'landed #2']);
  });

  it('leave off the second of two gates that do not know each other', () => {
    waiting('users', 'jobs', 'fairs');
    amend(2, {
      [GATES]: list('app.door'),
      [`${M}/0001_users.sql`]: pinOnAll('app.door'),
    });
    amend(4, {
      'packages/db/src/more.ts': 'more\n',
      [`${M}/0001_jobs.sql`]: `${pinOnAll('app.window')}--> statement-breakpoint\n${definer('job', 'app.window')}`,
    });
    next();
    const said = stack();
    expect(said).toContain('#4 stays off: a gate is not pinned');
    expect(said).toContain('job: app.door');
    expect(said).toContain('train: #6, #2');
  });

  it('leave off the one that puts the unused exports over the budget', () => {
    put(
      'tools/ci/unused-exports.ts',
      "import { existsSync } from 'node:fs';\nprocess.exit(existsSync('a') && existsSync('b') ? 1 : 0);\n",
    );
    save();
    git('push', '-q', 'origin', 'HEAD:main');
    git('fetch', '-q', 'origin');
    waiting('users', 'jobs');
    amend(2, { a: 'a\n' });
    amend(4, { b: 'b\n' });
    next();
    expect(stack()).toContain('#4 stays off: the unused exports are over the budget');
  });
});

describe('a gate that main has already', { timeout: 240_000 }, () => {
  it('is named to the pull request that does not pin it, before any slow test', () => {
    waiting('users');
    amend(2, { [`${M}/0001_users.sql`]: definer('user_of') });
    git('checkout', '-q', '--detach', 'origin/main');
    put(GATES, list('app.door'));
    save();
    git('push', '-q', 'origin', 'HEAD:main');
    git('fetch', '-q', 'origin');
    git('checkout', '-qB', 'main', 'origin/main');
    expect(next()).toContain('user_of: app.door');
    expect(starts('ci.yml') + starts('merge-train.yml')).toBe(0);
  });
});
