import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  addCounts,
  budgetRegressions,
  compareToBudget,
  countWarnings,
  lintTargets,
  parseBudget,
} from './lint.js';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));

describe('split lint targets', () => {
  it('lints each workspace once and everything else in a final run', () => {
    const t = lintTargets(ROOT);
    expect(t).toContainEqual(['apps/api']);
    expect(t).toContainEqual(['packages/core']);
    expect(t.at(-1)).toEqual([
      '.',
      '--ignore-pattern',
      'apps/**',
      '--ignore-pattern',
      'packages/**',
      '--ignore-pattern',
      'tools/*/**',
    ]);
    const dirs = t.slice(0, -1).flat();
    expect(new Set(dirs).size).toBe(dirs.length);
    // Every top-level directory is linted once: by its own run, or by the final run's `.`.
    const own = new Set(dirs.map((d) => d.split('/')[0]));
    const ignored = new Set(
      (t.at(-1) ?? []).filter((a) => a.endsWith('/**')).map((a) => a.split('/')[0]),
    );
    expect(own).toEqual(ignored);
  });

  it('T-887: every folder of tools/ is linted once, and no run opens too many of them', () => {
    const runs = lintTargets(ROOT).filter((t) => t[0]?.startsWith('tools/') === true);
    const folders = readdirSync(join(ROOT, 'tools'), { withFileTypes: true })
      .filter((d) => d.isDirectory())
      .map((d) => `tools/${d.name}`);
    expect(runs.flat().sort()).toEqual(folders.sort());
    for (const run of runs) expect(run.length).toBeLessThanOrEqual(8);
  });
});

const report = (...ruleIds: (string | null)[]) => [
  { messages: ruleIds.map((ruleId) => ({ ruleId, severity: 1 })) },
  { messages: [{ ruleId: 'no-var', severity: 2 }] },
];

describe('lint warning budget (T-818 AC 1)', () => {
  it('counts warnings per rule and ignores errors', () => {
    expect(countWarnings(report('max-lines', 'max-lines', 'complexity', null))).toEqual({
      'max-lines': 2,
      complexity: 1,
      '(none)': 1,
    });
    expect(addCounts({ a: 1 }, { a: 2, b: 1 })).toEqual({ a: 3, b: 1 });
  });

  it('fails when the count of any tracked rule rises', () => {
    const budget = { warnings: { 'max-lines': 2, complexity: 1 } };
    expect(compareToBudget({ 'max-lines': 2, complexity: 1 }, budget).errors).toEqual([]);
    expect(compareToBudget({ 'max-lines': 3, complexity: 1 }, budget).errors).toHaveLength(1);
  });

  it('fails on a warning from a rule that has no budget', () => {
    const out = compareToBudget({ 'no-console': 1 }, { warnings: {} });
    expect(out.errors[0]).toContain('no-console: 1 warnings, the budget is 0');
  });

  it('notes a fall so the budget can be lowered', () => {
    const out = compareToBudget({ 'max-lines': 1 }, { warnings: { 'max-lines': 2 } });
    expect(out.errors).toEqual([]);
    expect(out.notes[0]).toContain('down to 1 from 2');
  });

  it('lets a PR lower a budget and not raise it or add a rule', () => {
    const base = { warnings: { 'max-lines': 2 } };
    expect(budgetRegressions(base, { warnings: { 'max-lines': 1 } })).toEqual([]);
    expect(budgetRegressions(base, { warnings: { 'max-lines': 3 } })[0]).toContain(
      'raises max-lines from 2 to 3',
    );
    expect(budgetRegressions(base, { warnings: { 'max-lines': 2, other: 1 } })[0]).toContain(
      'other from 0 to 1',
    );
  });

  it('rejects a malformed budget file', () => {
    expect(() => parseBudget('{"warnings":{"x":-1}}')).toThrow();
    expect(parseBudget('{"warnings":{"x":1}}')).toEqual({ warnings: { x: 1 } });
  });
});
