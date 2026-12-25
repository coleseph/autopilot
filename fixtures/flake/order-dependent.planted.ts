/**
 * T-814 AC 4: a planted order-dependent pair, run only by tools/flake/report.test.ts through
 * fixtures/flake/vitest.config.ts. It is not a `*.test.ts` file, so no suite of the repository
 * runs it (tools/flake/planted-globs.test.ts checks every suite, coverage and Stryker glob).
 *
 * "reads the shared list" passes only when "leaves an item in the shared list" has not run
 * before it in the same file, so a shuffled order fails it under some seeds and not others.
 */
import { describe, expect, it } from 'vitest';

const shared: string[] = [];

describe('planted order dependence', () => {
  it('leaves an item in the shared list', () => {
    shared.push('left behind');
    expect(shared.length).toBeGreaterThan(0);
  });

  it('reads the shared list', () => {
    expect(shared).toEqual([]);
  });

  it('does not touch the shared list', () => {
    expect(1 + 1).toBe(2);
  });
});
