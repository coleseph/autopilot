import { describe, expect, it } from 'vitest';
import { MODULES } from './modules.ts';
import {
  changedModules,
  check,
  checkRatchet,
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

  it('fails a score under the floor and a missing floor (T-816 AC 1)', () => {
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

  it('fails an unexplained survivor and accepts an explained one (T-816 AC 2)', () => {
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

  it('fails a stale explanation once the mutant is killed (T-816 AC 2)', () => {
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

  it('leaves an excluded file out of the module that excludes it (T-816 AC 3)', () => {
    expect(changedModules(['packages/core/src/provenance/claims.ts'])).toEqual(['provenance']);
    expect(changedModules(['packages/core/src/policy/approval.ts'])).toEqual(['policy-rules']);
    expect(changedModules(['packages/core/src/policy/lane.ts'])).toEqual(['policy']);
  });

  it('selects only modules whose source or guarding tests changed (T-816 AC 3)', () => {
    expect(changedModules(['packages/core/src/policy/lane.ts', 'README.md'])).toEqual(['policy']);
    expect(changedModules(['apps/api/test/authz-matrix.test.ts'])).toEqual(['api-requests']);
    expect(changedModules(['apps/web/src/page.tsx'])).toEqual([]);
    expect(changedModules(['tools/mutation/survivors.json'])).toEqual([
      'state-machine',
      'policy',
      'policy-rules',
      'provenance',
      'provenance-checks',
      'submit-guard',
      'crypto',
      'api-authz',
      'api-routing',
      'api-requests',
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
  it('keeps the first module name and drops only flag values', () => {
    const none = { base: undefined, ratchet: undefined };
    expect(parseArgs(['api-authz'])).toEqual({ ...none, named: ['api-authz'] });
    expect(parseArgs(['--changed', 'origin/main', '--list'])).toEqual({
      ...none,
      base: 'origin/main',
      named: [],
    });
    expect(parseArgs(['crypto', '--changed', 'abc', 'policy'])).toEqual({
      ...none,
      base: 'abc',
      named: ['crypto', 'policy'],
    });
    expect(parseArgs(['--ratchet', 'origin/main'])).toEqual({
      ...none,
      ratchet: 'origin/main',
      named: [],
    });
    expect(parseArgs(['--check-only'])).toEqual({ ...none, named: [] });
  });
});

describe('floors only ratchet (T-816 AC 1, 2)', () => {
  const modules = {
    m: { mutate: ['packages/x/src/**/*.ts'], tests: ['packages/x/src/**/*.test.ts'] },
    n: { mutate: ['packages/y/src/**/*.ts'], tests: ['packages/y/src/**/*.test.ts'] },
  };
  const entry = (original: string) => ({
    file: 'packages/x/src/a.ts',
    mutator: 'StringLiteral',
    original,
    replacement: '""',
    reason,
  });
  const base = { floors: { m: 90, n: 80 }, survivors: { m: [entry("'a'")] } };

  it('fails a lowered or removed floor unless the override label is on', () => {
    const lowered = { floors: { m: 89.5 }, survivors: base.survivors };
    expect(checkRatchet(base, lowered, [], false, modules)).toEqual([
      'm: floor lowered 90% -> 89.5% (needs the mutation-floor-override label)',
      'n: floor removed (needs the mutation-floor-override label)',
    ]);
    expect(checkRatchet(base, lowered, [], true, modules)).toEqual([]);
    // Raising a floor, adding a module and an unchanged file all pass.
    expect(
      checkRatchet(
        base,
        { floors: { m: 95, n: 80, o: 70 }, survivors: base.survivors },
        [],
        false,
        modules,
      ),
    ).toEqual([]);
    // Before the tooling existed there is nothing to compare with.
    expect(checkRatchet(null, lowered, [], false, modules)).toEqual([]);
  });

  it('fails a new survivor when the module source did not change', () => {
    const head = { floors: base.floors, survivors: { m: [entry("'a'"), entry("'b'")] } };
    const errs = checkRatchet(base, head, ['packages/y/src/b.ts', 'README.md'], false, modules);
    expect(errs).toHaveLength(1);
    expect(errs[0]).toContain("m: survivors.json adds packages/x/src/a.ts StringLiteral `'b'`");
    expect(errs[0]).toContain('A new survivor is only legitimate when the code changed');
    expect(errs[0]).toContain('(needs the mutation-floor-override label)');
    // A test-only change does not count as a code change.
    expect(checkRatchet(base, head, ['packages/x/src/a.test.ts'], false, modules)).toHaveLength(1);
    // A change to the module's source makes the new entry legitimate.
    expect(checkRatchet(base, head, ['packages/x/src/a.ts'], false, modules)).toEqual([]);
    expect(checkRatchet(base, head, [], true, modules)).toEqual([]);
    // Removing or keeping an entry never needs the label.
    expect(checkRatchet(base, { floors: base.floors, survivors: {} }, [], false, modules)).toEqual(
      [],
    );
  });
});
