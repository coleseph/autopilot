import { describe, expect, it } from 'vitest';
import { budgetRegressions, compareToBudget, countUnused, parseBudget } from './unused-exports.js';

const report = {
  issues: [
    { file: 'a.ts', exports: [{ name: 'x' }, { name: 'y' }], types: [{ name: 'T' }] },
    { file: 'b.ts', exports: [{ name: 'z' }] },
    { file: 'c.ts', files: [{ name: 'c.ts' }] },
  ],
};

describe('unused export ratchet (T-818 AC 4)', () => {
  it('T-818 AC 4: counts unused exports and unused exported types from the knip report', () => {
    expect(countUnused(report)).toEqual({ exports: 3, types: 1 });
    expect(countUnused({ issues: [] })).toEqual({ exports: 0, types: 0 });
  });

  it('T-818 AC 4: fails when either count rises and notes a fall', () => {
    const budget = { exports: 3, types: 1 };
    expect(compareToBudget({ exports: 3, types: 1 }, budget)).toEqual({ errors: [], notes: [] });
    expect(compareToBudget({ exports: 4, types: 1 }, budget).errors).toHaveLength(1);
    expect(compareToBudget({ exports: 3, types: 2 }, budget).errors[0]).toContain('unused types');
    const fall = compareToBudget({ exports: 2, types: 1 }, budget);
    expect(fall.errors).toEqual([]);
    expect(fall.notes[0]).toContain('down to 2 from 3');
  });

  it('T-818 AC 4: a pull request cannot raise its own budget', () => {
    const base = { exports: 5, types: 2 };
    expect(budgetRegressions(base, { exports: 5, types: 2 })).toEqual([]);
    expect(budgetRegressions(base, { exports: 4, types: 2 })).toEqual([]);
    expect(budgetRegressions(base, { exports: 6, types: 2 })[0]).toContain(
      'raises exports from 5 to 6',
    );
    expect(budgetRegressions(base, { exports: 5, types: 3 })[0]).toContain('raises types');
  });

  it('T-818 AC 4: refuses a malformed budget file', () => {
    expect(parseBudget('{"exports":1,"types":0}')).toEqual({ exports: 1, types: 0 });
    expect(() => parseBudget('{"exports":-1,"types":0}')).toThrow();
    expect(() => parseBudget('{"exports":1}')).toThrow();
  });
});
