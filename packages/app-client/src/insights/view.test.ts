import type { InsightView, InsightsResponse } from '@autopilot/contracts';
import { describe, expect, it } from 'vitest';
import {
  actionSentence,
  confidenceLine,
  evidenceLine,
  headline,
  isInsightNotice,
  progressLine,
  sampleSize,
  topCard,
} from './view.js';

const g = (label: string, n: number, k: number) => ({
  label,
  n,
  k,
  mean: 0.5,
  lo: 0.25,
  hi: 0.75,
});
const item = (over: Partial<InsightView> = {}): InsightView => ({
  id: '0190f000-0000-7000-8000-0000000000a1',
  ruleKey: 'cover_letter',
  status: 'new',
  narrative: null,
  action: { kind: 'attach_cover_letter' },
  better: g('with a cover letter', 30, 15),
  worse: g('without a cover letter', 25, 5),
  confidence: 0.95,
  createdAt: '2026-12-20T00:00:00.000Z',
  ...over,
});
const resp = (items: InsightView[], resolved = 55): InsightsResponse => ({
  minSample: 20,
  totals: { submitted: 60, resolved, positive: 20, pending: 5 },
  items,
});

describe('insights view (T-724)', () => {
  it('states each action in plain words', () => {
    expect(actionSentence(item({ action: { kind: 'set_min_fit', value: 70 } }))).toContain('70');
    expect(headline(item({ action: { kind: 'apply_early', maxPostingAgeDays: 3 } }))).toContain(
      '3 days',
    );
  });
  it('restates only numbers from the evidence', () => {
    expect(evidenceLine(g('with a cover letter', 30, 15))).toBe(
      'with a cover letter: 50% replied (likely 25% to 75%), 30 applications',
    );
  });
  it('turns the strongest open suggestion into the Today card, with its sample size', () => {
    const weaker = item({ id: '0190f000-0000-7000-8000-0000000000a2', confidence: 0.92 });
    const card = topCard(resp([weaker, item()]));
    expect(card).toMatchObject({ status: 'ready', id: item().id, sampleSize: 55 });
  });
  it('skips decided suggestions and shows progress when nothing is shown', () => {
    expect(topCard(resp([item({ status: 'applied' })]))).toBeNull();
    expect(topCard(resp([], 8))).toEqual({ status: 'too_small', sampleSize: 8, needed: 20 });
    expect(topCard(resp([], 55))).toBeNull();
    expect(progressLine(resp([], 8))).toContain('8 of your 60');
  });
  it('words every action in its headline and its sentence, and every notice and count', () => {
    const kinds: InsightView['action'][] = [
      { kind: 'set_min_fit', value: 70 },
      { kind: 'attach_cover_letter' },
      { kind: 'apply_early', maxPostingAgeDays: 3 },
    ];
    for (const action of kinds) {
      expect(headline(item({ action }))).toContain('more replies');
      expect(actionSentence(item({ action }))).toMatch(/^Suggested: /u);
    }
    expect(isInsightNotice('accepted')).toBe(true);
    expect(isInsightNotice('nope')).toBe(false);
    expect(isInsightNotice(undefined)).toBe(false);
    expect(sampleSize(item())).toBe(55);
    expect(confidenceLine(item())).toContain('95%');
  });
});
