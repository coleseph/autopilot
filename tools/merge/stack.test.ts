/**
 * T-887: several pull requests that each add a migration ride one train, and land one after the other.
 * Whole queue runs and the real stacking job, against a throwaway repository and a stand-in `gh`.
 */
import { mkdtempSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { nextCar } from './follow.ts';
import { carList, listId, mayStack, readCarList } from './stack.ts';
import {
  type Run,
  amend,
  change,
  entries,
  finish,
  git,
  headOf,
  landed,
  next,
  passChecks,
  put,
  read,
  root,
  run,
  save,
  stack,
  starts,
  train,
  waiting,
} from './stack-rig.ts';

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

  it('go on when one of them took main by itself in between (T-887)', () => {
    waiting('users', 'jobs', 'fairs');
    next();
    stack();
    next();
    finish('success');
    const tested = git('rev-parse', 'origin/merge-train^{tree}');
    expect(next()).toContain('#6 wait: the train that is landing gives it main');
    expect(landed()).toEqual(['landed #2']);

    // Someone prepares #6 by hand, for a main that does not hold #4 yet.
    git('fetch', '-q', 'origin');
    git('checkout', '-qB', 'pr6', 'origin/pr6');
    const done = run('prep.ts', [], {});
    expect(done.status, done.stderr).toBe(0);
    git('push', '-q', 'origin', 'pr6');
    git('checkout', '-q', 'main');
    const prepared = headOf(6);

    passChecks(4);
    expect(next()).toContain('#6 takes main with the files the train tested');
    expect(landed()).toEqual(['landed #2', 'landed #4']);
    git('fetch', '-q', 'origin');
    expect(git('log', '-1', '--format=%P', 'origin/pr6').split(' ')[0]).toBe(prepared);
    passChecks(6);
    next();
    expect(landed()).toEqual(['landed #2', 'landed #4', 'landed #6']);
    expect(git('rev-parse', 'origin/main^{tree}')).toBe(tested);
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

describe('a train that was dropped', { timeout: 240_000 }, () => {
  it('because one of them was pushed to is stacked again, also after two trains', () => {
    waiting('users', 'jobs', 'fairs');
    next();
    for (const n of [1, 2]) {
      expect(stack()).toContain('train: #2, #4, #6');
      next();
      amend(4, { 'packages/db/src/jobs.ts': `edit ${String(n)}\n` });
      const said = next();
      expect(said).toContain('train dropped: #4 changed');
      expect(said).toContain('train: stacking #2, #4, #6');
    }
    expect(starts('merge-train.yml')).toBe(3);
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
  it('stacks the same ones twice at most, and has an end for one main', () => {
    const cars = [{ number: 2, sha: 'a'.repeat(40) }];
    const pushed = [{ number: 2, sha: 'b'.repeat(40) }];
    const titles = (...of: (typeof cars)[]) =>
      of.map((c) => ({ display_title: `merge-train ${listId(c)}` }));
    expect(mayStack([], cars)).toBe(true);
    expect(mayStack(titles(cars), cars)).toBe(true);
    expect(mayStack(titles(cars, cars), cars)).toBe(false);
    expect(mayStack(titles(cars, cars), pushed)).toBe(true);
    const many = Array.from({ length: 8 }, (_, i) => [{ number: i + 10, sha: 'c'.repeat(40) }]);
    expect(mayStack(titles(...many.slice(1)), pushed)).toBe(true);
    expect(mayStack(titles(...many), pushed)).toBe(false);
  });
  it('the workflow names its run after the list, so that the queue can count', () => {
    const yml = readFileSync(
      new URL('../../.github/workflows/merge-train.yml', import.meta.url),
      'utf8',
    );
    expect(yml).toContain('\nrun-name: merge-train ${{ inputs.list }}\n');
  });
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
