import { describe, expect, it } from 'vitest';
import type { EarlyCareerRead } from './early-career.js';
import {
  monthsSinceGraduation,
  orderForStage,
  stagePreferredKinds,
  type RoleForStage,
} from './early-career-fit.js';

const NOW = new Date('2027-01-15T00:00:00Z');
const read = (
  kind: EarlyCareerRead['kind'],
  over: Partial<EarlyCareerRead> = {},
): EarlyCareerRead => ({
  kind,
  yearsAsked: null,
  askedTooMuch: false,
  ...over,
});
const roles: RoleForStage[] = [
  { id: 'senior', read: read(null) },
  { id: 'entry-3y', read: read('entry_level', { yearsAsked: 3, askedTooMuch: true }) },
  { id: 'entry', read: read('entry_level') },
  { id: 'intern', read: read('internship') },
  { id: 'coop', read: read('co_op') },
  { id: 'grad', read: read('graduate_program'), startYear: 2027 },
  { id: 'grad-far', read: read('graduate_program'), startYear: 2031 },
];

describe('what the answer does to the order (T-854 part 2)', () => {
  it('T-854 AC 1: a student sees internships and co-ops first, and the first ten hold no poor fit ahead of them', () => {
    const ids = orderForStage(
      { stage: 'student', graduation: { year: 2028, month: 5 } },
      roles,
      NOW,
    );
    expect(ids.slice(0, 2)).toEqual(['intern', 'coop']);
    expect(ids.indexOf('entry')).toBeLessThan(ids.indexOf('entry-3y'));
    expect(ids.indexOf('senior')).toBeGreaterThan(ids.indexOf('entry-3y'));
  });

  it('T-854 AC 1: a student finishing within a year also sees the programmes that start after graduation', () => {
    const ids = orderForStage(
      { stage: 'student', graduation: { year: 2027, month: 5 } },
      roles,
      NOW,
    );
    expect(ids.slice(0, 3)).toEqual(['intern', 'coop', 'grad']);
    expect(ids.indexOf('grad-far')).toBeGreaterThan(ids.indexOf('entry'));
  });

  it('T-854 AC 1: a recent graduate sees programmes and honest entry-level jobs first, internships last among the rest', () => {
    const ids = orderForStage(
      { stage: 'recent_graduate', graduation: { year: 2026, month: 6 } },
      roles,
      NOW,
    );
    expect(ids.slice(0, 2)).toEqual(['grad', 'entry']);
    expect(ids.indexOf('entry-3y')).toBeGreaterThan(ids.indexOf('grad-far'));
    expect(ids.indexOf('intern')).toBeGreaterThan(ids.indexOf('entry-3y'));
  });

  it('T-854 AC 1: every other answer keeps the order it came in, and nothing is dropped', () => {
    for (const stage of ['working', 'between_jobs', 'changing_field'] as const)
      expect(orderForStage({ stage }, roles, NOW)).toEqual(roles.map((r) => r.id));
    const ids = orderForStage({ stage: 'student' }, roles, NOW);
    expect([...ids].sort()).toEqual(roles.map((r) => r.id).sort());
  });

  it('counts months from the graduation month, negative while still studying', () => {
    expect(monthsSinceGraduation({ year: 2027, month: 5 }, NOW)).toBe(-4);
    expect(monthsSinceGraduation({ year: 2026, month: 1 }, NOW)).toBe(12);
  });
});

describe('stagePreferredKinds (T-854 part 3b)', () => {
  it('T-854 AC 1: lists the kinds a chosen stage puts first, from the stage alone', () => {
    expect(stagePreferredKinds('student')).toEqual(['internship', 'co_op', 'entry_level']);
    expect(stagePreferredKinds('recent_graduate')).toEqual(['graduate_program', 'entry_level']);
    for (const s of ['working', 'between_jobs', 'changing_field'] as const) {
      expect(stagePreferredKinds(s)).toEqual([]);
    }
  });
});
