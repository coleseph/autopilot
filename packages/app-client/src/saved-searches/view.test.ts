import { describe, expect, it } from 'vitest';
import { channelsText, createBodyOf, describeFilters } from './view.js';

describe('saved search view (T-963)', () => {
  it('describes a search in words, and an empty one as every job', () => {
    expect(describeFilters({})).toBe('Every job');
    expect(
      describeFilters({ q: 'data', remote: ['remote', 'hybrid'], minPay: 120000, postedWithin: 7 }),
    ).toBe('"data", Remote or Hybrid, 120,000 or more a year, posted in the last 7 days');
  });

  it('names the ways to be told, always starting with the app', () => {
    expect(channelsText({ byEmail: false, byPush: false })).toBe('in the app');
    expect(channelsText({ byEmail: true, byPush: true })).toBe('in the app, by email, by push');
  });

  it('turns a form into a body, and refuses a blank name or an unknown cadence', () => {
    const base = {
      name: ' Data ',
      q: ' data engineer ',
      remote: ['remote', 'bogus'],
      cadence: 'weekly',
      byEmail: true,
      byPush: false,
    };
    expect(createBodyOf(base)).toEqual({
      name: 'Data',
      filters: { q: 'data engineer', remote: ['remote'] },
      cadence: 'weekly',
      byEmail: true,
      byPush: false,
    });
    expect(createBodyOf({ ...base, name: ' ' })).toBeUndefined();
    expect(createBodyOf({ ...base, cadence: 'hourly' })).toBeUndefined();
    expect(createBodyOf({ ...base, q: '', remote: [] })?.filters).toEqual({});
  });
});
