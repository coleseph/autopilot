import { DRAFT_ITEM_REASONS, type NeedsYouItem } from '@autopilot/contracts';
import { describe, expect, it } from 'vitest';
import { itemHeading, OUTCOME_TEXT, reasonText } from './index.js';

const ITEM: NeedsYouItem = {
  id: '0190f000-0000-7000-8000-00000000000b',
  applicationId: '0190f000-0000-7000-8000-00000000000c',
  kind: 'field',
  reason: 'unknown_question',
  questionText: 'Why us?',
  options: [],
  intentKey: null,
  suggestion: null,
  job: { title: 'Backend Engineer', company: 'Example Payments' },
  canSave: false,
  sensitive: false,
  createdAt: '2026-12-19T00:00:00.000Z',
};

describe('needs-you words', () => {
  it('explains known reasons and never shows an unknown code', () => {
    expect(reasonText('captcha_or_login_wall')).toContain('only you can do');
    expect(reasonText('brand_new_code')).toBe('This needs your input.');
    expect(reasonText('constructor')).toBe('This needs your input.');
  });

  it.each(DRAFT_ITEM_REASONS)('explains the draft reason %s in words (T-810)', (reason) => {
    expect(reasonText(reason)).not.toBe('This needs your input.');
    expect(reasonText(reason)).not.toMatch(/_/);
  });

  it('names the job and company when known', () => {
    expect(itemHeading(ITEM)).toBe('Backend Engineer at Example Payments');
    expect(itemHeading({ ...ITEM, job: null })).toBe('Application');
    expect(itemHeading({ ...ITEM, job: { title: 'SRE', company: null } })).toBe('SRE');
  });

  it('has a message for every outcome', () => {
    for (const o of ['waiting', 'resuming', 'resumed', 'withdrawn', 'none'] as const)
      expect(OUTCOME_TEXT[o].length).toBeGreaterThan(0);
  });
});
