/** T-964 D1 and AC 1: the summary is a template over facts; it carries no description text. */
import { describe, expect, it } from 'vitest';
import { publicSummary } from './summary.js';

const base = {
  title: 'Senior Backend Engineer',
  company: 'Acme',
  places: ['Austin, Texas'],
  remoteType: 'hybrid' as const,
  pay: { min: 150000, max: 180000, currency: 'USD' },
  firstListedAt: new Date('2026-12-12T10:00:00Z'),
};

describe('publicSummary (T-964 D1)', () => {
  it('writes the template from facts only', () => {
    expect(publicSummary(base)).toBe(
      'Acme is hiring: Senior Backend Engineer in Austin, Texas, hybrid. Pay as stated in the posting: $150,000 to $180,000 a year. First listed 12 December 2026.',
    );
  });

  it('leaves out what the posting did not state', () => {
    const s = publicSummary({ ...base, pay: null, remoteType: null, places: [] });
    expect(s).toBe('Acme is hiring: Senior Backend Engineer. First listed 12 December 2026.');
  });

  it('states one pay figure once, and other currencies by code', () => {
    expect(publicSummary({ ...base, pay: { min: 90000, max: 90000, currency: 'EUR' } })).toContain(
      '90,000 EUR a year',
    );
  });

  it('cuts a hostile field to one short line, with no control characters', () => {
    const s = publicSummary({ ...base, title: `Engineer\n\n${'word '.repeat(200)}` });
    expect(s.includes('\n')).toBe(false);
    expect(s.length).toBeLessThan(400);
  });

  it('shows at most three places', () => {
    const s = publicSummary({ ...base, places: ['A', 'B', 'C', 'D'] });
    expect(s).toContain('A; B; C');
    expect(s).not.toContain('; D');
  });
});
