import type { StartAnswer } from '@autopilot/contracts';
import { describe, expect, it } from 'vitest';
import { jobCard, payText, postedText, startView } from './view.js';

const NOW = new Date('2026-12-31T12:00:00Z');
const answer = (over: Partial<StartAnswer>): StartAnswer => ({
  state: { v: 1, facts: {}, asked: [], skipped: [], declined: [] },
  count: { is: 'ok', fits: 412, depends: 236 },
  jobs: { is: 'ok', jobs: [] },
  rulesOnly: false,
  choice: null,
  lines: [],
  next: null,
  panel: [],
  payCheck: null,
  ...over,
});

describe('T-867: what the chat shows', () => {
  it('words a pay range, one figure and no pay', () => {
    expect(payText({ min: 120000, max: 150000, period: 'year' })).toBe(
      '$120,000 to $150,000 a year',
    );
    expect(payText({ min: null, max: 45, period: 'hour' })).toBe('$45 an hour');
    expect(payText(null)).toBe('Pay not given');
  });

  it('words the age of a posting', () => {
    expect(postedText('2026-12-31T01:00:00Z', NOW)).toBe('Posted today');
    expect(postedText('2026-12-28T12:00:00Z', NOW)).toBe('Posted 3 days ago');
    expect(postedText(null, NOW)).toBeNull();
  });

  it('makes a card of facts only', () => {
    const card = jobCard(
      {
        id: '11111111-1111-4111-8111-111111111111',
        title: 'Backend Engineer',
        company: 'Acme',
        place: null,
        pay: null,
        postedAt: null,
      },
      NOW,
    );
    expect(card).toMatchObject({ place: 'Place not given', pay: 'Pay not given', posted: null });
  });

  it('counts "10,000+" and sends back the number that was shown', () => {
    const v = startView(answer({ count: { is: 'ok', fits: 10000, depends: 3 } }), NOW);
    expect(v.fits).toBe('10,000+');
    expect(v.shownFits).toBe(10000);
    expect(v.canSave).toBe(true);
  });

  it('says the count is unavailable only when it failed, not when a limit was reached', () => {
    const v = startView(answer({ count: { is: 'refused', by: 'unavailable' } }), NOW);
    expect(v).toMatchObject({ fits: null, notice: 'unavailable', canSave: false });
    expect(startView(answer({ count: { is: 'refused', by: 'limit' } }), NOW).notice).toBeNull();
  });
});
