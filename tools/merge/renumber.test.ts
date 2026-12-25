/** T-809: migration numbers follow merge order. */
import { describe, expect, it } from 'vitest';
import { extendsMain, type Journal, planMigrations, renameTags } from './renumber.ts';

const journal = (...tags: [string, number][]): Journal => ({
  version: '7',
  dialect: 'postgresql',
  entries: tags.map(([tag, when], idx) => ({ idx, version: '7', when, tag, breakpoints: true })),
});
const main = journal(['0000_a', 10], ['0092_b', 100]);

describe('planMigrations', () => {
  it('moves a beaten migration to the next free number with a later `when`', () => {
    const branch = journal(['0000_a', 10], ['0092_mine', 90]);
    const p = planMigrations(main, branch, ['0092_mine'], 500);
    expect(p.renames).toEqual([{ from: '0092_mine', to: '0093_mine' }]);
    expect(p.journal.entries.at(-1)).toMatchObject({ idx: 2, when: 500, tag: '0093_mine' });
  });
  it('keeps the order of several migrations and gives each its own time', () => {
    const branch = journal(['0000_a', 10], ['0091_x', 80], ['0092_y', 81]);
    const p = planMigrations(main, branch, ['0092_y', '0091_x'], 500);
    expect(p.journal.entries.slice(2).map((e) => [e.tag, e.when])).toEqual([
      ['0093_x', 500],
      ['0094_y', 501],
    ]);
  });
  it('stays later than main even when the clock is behind', () => {
    const p = planMigrations(main, journal(['0092_m', 5]), ['0092_m'], 50);
    expect(p.journal.entries.at(-1)?.when).toBe(101);
  });
  it('changes nothing the second time', () => {
    const once = planMigrations(main, journal(['0092_m', 5]), ['0092_m'], 500).journal;
    expect(planMigrations(main, once, ['0093_m'], 900)).toEqual({ journal: once, renames: [] });
  });
  it('refuses to touch a migration that is on main, or one the journal does not list', () => {
    expect(() => planMigrations(main, main, ['0092_b'], 1)).toThrow('already on main');
    expect(() => planMigrations(main, main, ['0093_z'], 1)).toThrow('not in the branch');
  });
});

describe('renameTags', () => {
  it('does not chain renames or touch longer names', () => {
    const r = [
      { from: '0093_x', to: '0094_x' },
      { from: '0094_x', to: '0095_x' },
    ];
    expect(renameTags('0093_x.sql 0094_x 0093_x_more', r)).toBe('0094_x.sql 0095_x 0093_x_more');
  });
});

describe('extendsMain', () => {
  it('accepts added entries, and no change to the ones main has', () => {
    expect(extendsMain(main, journal(['0000_a', 10], ['0092_b', 100], ['0093_c', 200]))).toBe(true);
    expect(extendsMain(main, journal(['0000_a', 10], ['0092_b', 150], ['0093_c', 200]))).toBe(
      false,
    );
    expect(extendsMain(main, journal(['0000_a', 10], ['0093_c', 200]))).toBe(false);
    expect(extendsMain(main, journal(['0000_a', 10]))).toBe(false);
  });
});
