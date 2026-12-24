import { describe, expect, it } from 'vitest';
import { MODULES } from './modules.ts';
import {
  changedModules,
  check,
  globToRegExp,
  parseArgs,
  score,
  type MutationReport,
} from './run.ts';

const SRC = "export const A = 'a';\nexport const ok = (n: number) => n > 1;\n";
const mutant = (
  status: string,
  line: number,
  col: number,
  endCol: number,
  mutatorName: string,
  replacement: string,
) => ({
  mutatorName,
  replacement,
  status,
  location: { start: { line, column: col }, end: { line, column: endCol } },
});
const report = (...mutants: ReturnType<typeof mutant>[]): MutationReport => ({
  files: { 'packages/x/src/a.ts': { source: SRC, mutants } },
});
const killed = mutant('Killed', 2, 34, 39, 'EqualityOperator', 'n >= 1');
const survived = mutant('Survived', 1, 18, 21, 'StringLiteral', '""');
const reason = 'a constant only the tests name; T-816 test fixture reason';

describe('mutation run checks (T-816)', () => {
  it('scores detected over detected plus undetected, ignoring errors', () => {
    expect(score(report(killed, survived, mutant('CompileError', 2, 1, 2, 'X', 'y'))).score).toBe(
      50,
    );
    expect(score(report(killed, mutant('Timeout', 2, 1, 2, 'X', 'y'))).score).toBe(100);
    expect(score(report()).score).toBe(100);
  });

  it('fails a score under the floor and a missing floor', () => {
    expect(
      check('m', report(killed, survived), 60, [
        {
          file: 'packages/x/src/a.ts',
          mutator: 'StringLiteral',
          original: "'a'",
          replacement: '""',
          reason,
        },
      ]).problems,
    ).toEqual(['m: mutation score 50% is under its floor 60%']);
    expect(check('m', report(killed), undefined, []).problems).toEqual([
      'm: no floor in tools/mutation/floors.json',
    ]);
  });

  it('fails an unexplained survivor and accepts an explained one', () => {
    const p = check('m', report(killed, survived), 50, []).problems;
    expect(p).toHaveLength(1);
    expect(p[0]).toContain('survivor packages/x/src/a.ts:1 StringLiteral `\'a\'` -> `""`');
    expect(
      check('m', report(killed, survived), 50, [
        {
          file: 'packages/x/src/a.ts',
          mutator: 'StringLiteral',
          original: "'a'",
          replacement: '""',
          reason,
        },
      ]).problems,
    ).toEqual([]);
  });

  it('fails a stale explanation once the mutant is killed', () => {
    const p = check('m', report(killed), 50, [
      {
        file: 'packages/x/src/a.ts',
        mutator: 'StringLiteral',
        original: "'a'",
        replacement: '""',
        reason,
      },
    ]).problems;
    expect(p).toEqual([
      "m: survivors.json lists packages/x/src/a.ts StringLiteral `'a'`, which no longer survives (remove it)",
    ]);
  });

  it('matches globs the way the module list writes them', () => {
    expect(
      globToRegExp('packages/core/src/policy/**/*.ts').test('packages/core/src/policy/lane.ts'),
    ).toBe(true);
    expect(
      globToRegExp('packages/core/src/policy/**/*.ts').test('packages/core/src/policy/a/b.ts'),
    ).toBe(true);
    expect(
      globToRegExp('packages/core/src/policy/**/*.ts').test('packages/core/src/policyx/lane.ts'),
    ).toBe(false);
    expect(
      globToRegExp('apps/api/test/defineRoute.test.ts').test('apps/api/test/defineRouteXtest.ts'),
    ).toBe(false);
  });

  it('selects only modules whose source or guarding tests changed', () => {
    expect(changedModules(['packages/core/src/policy/lane.ts', 'README.md'])).toEqual(['policy']);
    expect(changedModules(['apps/api/test/authz-matrix.test.ts'])).toEqual(['api-routing']);
    expect(changedModules(['apps/web/src/page.tsx'])).toEqual([]);
    expect(changedModules(['tools/mutation/survivors.json'])).toEqual([
      'state-machine',
      'policy',
      'provenance',
      'submit-guard',
      'crypto',
      'api-authz',
      'api-routing',
    ]);
  });

  it('every module names source and tests', () => {
    for (const [name, m] of Object.entries(MODULES)) {
      expect(m.mutate.length, name).toBeGreaterThan(0);
      expect(m.tests.length, name).toBeGreaterThan(0);
    }
  });
});

describe('parseArgs', () => {
  it('keeps the first module name and drops only the --changed base', () => {
    expect(parseArgs(['api-authz'])).toEqual({ base: undefined, named: ['api-authz'] });
    expect(parseArgs(['--changed', 'origin/main', '--list'])).toEqual({
      base: 'origin/main',
      named: [],
    });
    expect(parseArgs(['crypto', '--changed', 'abc', 'policy'])).toEqual({
      base: 'abc',
      named: ['crypto', 'policy'],
    });
    expect(parseArgs(['--check-only'])).toEqual({ base: undefined, named: [] });
  });
});
