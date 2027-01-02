import type { StartFacts } from '@autopilot/contracts';
import { describe, expect, it } from 'vitest';
import { panelLines } from './panel.js';
import { isSalesTitle } from './sales.js';

const names = {
  title: (id: string) => (id === 't1' ? 'Account Executive' : null),
  place: (id: string) => (id === 'p1' ? 'Austin, TX' : null),
  state: () => null,
};

describe('T-867: What I know so far', () => {
  it('has one plain line for each fact and leaves out a name it does not know', () => {
    const facts: StartFacts = {
      titles: { value: ['t1', 'unknown'], origin: 'said', confirmed: true },
      where: {
        value: { modes: ['remote'], places: [{ placeId: 'p1', radiusKm: 50 }], states: [] },
        origin: 'said',
        confirmed: true,
      },
      lowestPay: {
        value: { amount: 90000, period: 'year', currency: 'USD' },
        origin: 'tapped',
        confirmed: true,
      },
      needsSponsorship: { value: false, origin: 'tapped', confirmed: true },
    };
    expect(panelLines(facts, names).map((l) => [l.fact, l.text])).toEqual([
      ['titles', 'Account Executive'],
      ['where', 'Remote, Austin, TX'],
      ['lowestPay', '$90,000 a year'],
      ['needsSponsorship', 'Needs no visa sponsorship'],
    ]);
  });

  it('names sales titles, and only them', () => {
    expect(isSalesTitle('Account Executive')).toBe(true);
    expect(isSalesTitle('Sales Development Representative')).toBe(true);
    expect(isSalesTitle('Backend Engineer')).toBe(false);
    expect(isSalesTitle('Salesforce Administrator')).toBe(false);
  });
});
