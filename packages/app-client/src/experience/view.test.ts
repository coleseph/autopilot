import type { ExperienceFact, ExperienceItem } from '@autopilot/contracts';
import { describe, expect, it } from 'vitest';
import {
  dateFromInput,
  dateRange,
  EVIDENCE_IDEAS,
  experienceFailure,
  factBadges,
  KIND_TEXT,
  monthValue,
  toReview,
} from './view.js';

const fact = (over: Partial<ExperienceFact> = {}): ExperienceFact => ({
  id: 'f',
  itemId: null,
  text: 'Did a thing',
  metric: null,
  tools: [],
  origin: 'resume',
  verified: false,
  neverUse: false,
  isPublic: false,
  isNew: false,
  userEdited: false,
  hasSource: false,
  ...over,
});

describe('T-844: prompts for someone with little paid work', () => {
  it('points every idea at a kind the form offers, and only paid work at a job', () => {
    for (const i of EVIDENCE_IDEAS) expect(KIND_TEXT[i.kind]).toBeDefined();
    expect(EVIDENCE_IDEAS.filter((i) => i.kind === 'role').map((i) => i.title)).toEqual([
      'Part-time and summer work',
    ]);
    // Caring for someone is private: the prompt says it is a choice.
    expect(EVIDENCE_IDEAS.find((i) => i.title.startsWith('Caring'))?.prompt).toMatch(/^Only if/);
  });
});

describe('experience bank view (T-721)', () => {
  it('writes date ranges in plain words', () => {
    const m = (date: string) => ({ date, precision: 'month' as const });
    expect(dateRange({ start: m('2021-03-01'), end: null, isCurrent: true })).toBe(
      'Mar 2021 to Present',
    );
    expect(
      dateRange({
        start: { date: '2019-01-01', precision: 'year' },
        end: { date: '2022-01-01', precision: 'year' },
        isCurrent: false,
      }),
    ).toBe('2019 to 2022');
    expect(dateRange({ start: null, end: null, isCurrent: false })).toBe('');
    expect(dateRange({ start: m('2021-03-01'), end: null, isCurrent: false })).toBe(
      'From Mar 2021',
    );
  });

  it('reads month or year input, refuses anything else', () => {
    expect(dateFromInput('2021-03')).toEqual({ date: '2021-03-01', precision: 'month' });
    expect(dateFromInput('2019')).toEqual({ date: '2019-01-01', precision: 'year' });
    expect(dateFromInput(' ')).toBeNull();
    expect(dateFromInput('2021-13')).toBe('invalid');
    expect(dateFromInput('March')).toBe('invalid');
    expect(monthValue({ date: '2021-03-01', precision: 'month' })).toBe('2021-03');
    expect(monthValue({ date: '2019-01-01', precision: 'year' })).toBe('2019');
  });

  it('badges say where a fact stands', () => {
    expect(factBadges(fact({ isNew: true })).map((b) => b.label)).toEqual(['New: please review']);
    expect(
      factBadges(fact({ verified: true, userEdited: true, neverUse: true })).map((b) => b.label),
    ).toEqual(['Verified', 'Edited by you', 'Never used']);
    expect(factBadges(fact({ origin: 'user' })).map((b) => b.label)).toEqual(['Added by you']);
  });

  it('counts facts waiting for review across items and loose facts', () => {
    const item = { facts: [fact({ isNew: true }), fact({ isNew: true, verified: true })] };
    expect(toReview([item as unknown as ExperienceItem], [fact({ isNew: true })])).toBe(2);
  });

  it('shows only fixed failure text', () => {
    expect(experienceFailure('limit_reached')).toMatch(/limit/);
    expect(experienceFailure('<script>')).toMatch(/unavailable/);
  });
});
