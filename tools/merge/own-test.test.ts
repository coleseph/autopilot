/** T-887: the pull request that brings the failed test steps off the train, and waits for a push. */
import { describe, expect, it } from 'vitest';
import { bringFailed } from './own-test.ts';
import { amend, change, finish, next, read, stack, train, waiting } from './stack-rig.ts';

const OWN = 'packages/db/src/jobs.int.test.ts';
const OLD = 'packages/db/src/old.test.ts';

describe('bringFailed', () => {
  const [a, b, c] = ['a', 'b', 'c'].map((x, i) => ({ number: i + 1, sha: x })) as [
    { number: number; sha: string },
    { number: number; sha: string },
    { number: number; sha: string },
  ];
  const files: Readonly<Record<string, readonly string[]>> = {
    a: [OLD, 'packages/db/src/a.ts'],
    b: [OWN],
    c: ['packages/db/src/c.ts'],
  };
  const blamed = (failed: readonly string[], of = files) =>
    bringFailed(
      [a, b, c],
      failed,
      (path) => path === OLD,
      (car) => of[car.sha] ?? [],
    );

  it('names the one that brings the failed test, with the test', () => {
    expect(blamed(['.github', OWN, OWN])).toEqual([{ ...b, tests: [OWN] }]);
    expect(blamed([OLD, OWN])).toEqual([{ ...b, tests: [OWN] }]);
  });
  it('blames nobody for a test that main has, also when one of them changed it', () => {
    expect(blamed([OLD])).toEqual([]);
  });
  it('blames nobody for a file that is not a test, or that two of them bring', () => {
    expect(blamed(['packages/db/src/c.ts', '.github'])).toEqual([]);
    expect(blamed([OWN], { ...files, c: [OWN] })).toEqual([]);
    expect(blamed([])).toEqual([]);
  });
});

describe('a train that fails twice', { timeout: 240_000 }, () => {
  /** Three on a train; #4 brings a test. Every job fails, and the annotations point at `path`. */
  const failing = (path: string): string => {
    waiting('users', 'jobs', 'pages');
    amend(4, { [OWN]: 'test\n' });
    next();
    stack();
    next();
    finish('failure');
    expect(next()).toContain('wait');
    finish('failure');
    change((s) => {
      const ci = s.runs.findLast((r) => r.workflow === 'ci.yml');
      Object.assign(ci ?? {}, {
        jobs: [
          { id: 70, name: 'integration (1)', conclusion: 'success', steps: [] },
          { id: 71, name: 'integration (2)', conclusion: 'failure', steps: [] },
        ],
      });
      Object.assign(s, { annotations: { 71: [{ path, annotation_level: 'failure' }] } });
    });
    return next();
  };
  const told = (number: number): string[] =>
    (read().pulls.find((p) => p.number === number)?.comments ?? []).filter((c) =>
      c.includes('merge-queue rejected'),
    );

  it('on the test of one of them goes on without that one, until it is pushed to', () => {
    const out = failing(OWN);
    expect(out).toContain('#4 steps off the train');
    expect(out).toContain('train: stacking #2, #6');
    expect(told(4)).toHaveLength(1);
    expect(told(4)[0]).toContain(OWN);
    expect(told(4)[0]).toContain('#2, #6');
    expect([...told(2), ...told(6)]).toEqual([]);

    // It stays off while the others land.
    stack();
    next();
    finish('success');
    expect(next()).toContain('#4 wait');
    expect(train()).not.toBe('');
    amend(4, { [OWN]: 'mended\n' });
    expect(next()).not.toContain('#4 wait: its tests fail');
  });
  it('on a test that none of them brings is halved as before', () => {
    const out = failing('packages/db/src/elsewhere.test.ts');
    expect(out).toContain('train: testing #2, #4\n');
    expect(told(4)).toEqual([]);
  });
});
