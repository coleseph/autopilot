/** T-852: facts on the card, and the sorting, filters and paging that live in the address. */
import type { QueueItem } from '@autopilot/contracts';
import { describe, expect, it } from 'vitest';
import {
  applyFeed,
  factLines,
  feedSearch,
  parseFeedState,
  payText,
  yearlyPay,
  PAGE_SIZE,
  type FeedState,
} from './feed.js';

const item = (id: string, over: Partial<QueueItem> = {}) =>
  ({
    matchId: id,
    location: 'Austin, TX',
    workStyle: 'onsite',
    pay: { min: 90_000, max: 110_000, currency: 'USD', period: 'year' },
    workType: null,
    ageDays: 3,
    ...over,
  }) as QueueItem;

const query = (search: string): Record<string, string> =>
  Object.fromEntries(
    search.split('&').map((pair) => {
      const [k = '', v = ''] = pair.split('=');
      return [k, decodeURIComponent(v)] as const;
    }),
  );

const state = (over: Partial<FeedState> = {}): FeedState => ({ ...parseFeedState({}), ...over });

describe('T-852 card facts', () => {
  it('reads place, work style, pay, work type and age in that order, saying what is not given', () => {
    expect(
      factLines(item('a', { location: null, workStyle: null, pay: null, ageDays: null })),
    ).toEqual([
      { label: 'Place', value: 'Place not given' },
      { label: 'Work style', value: 'Work style not given' },
      { label: 'Pay', value: 'Pay not given' },
      { label: 'Work type', value: 'Work type not given' },
      { label: 'Age', value: 'Posting date unknown' },
    ]);
    expect(factLines(item('a', { workStyle: 'remote', ageDays: 1 })).map((f) => f.value)).toEqual([
      'Austin, TX',
      'Remote',
      'USD 90,000 to 110,000 a year',
      'Work type not given',
      'Posted 1 day ago',
    ]);
  });

  it('writes one-sided pay without inventing the other side', () => {
    expect(payText({ min: null, max: 40_000, currency: null, period: 'year' })).toBe(
      'Up to 40,000 a year',
    );
    expect(payText({ min: 60_000, max: null, currency: 'EUR', period: 'month' })).toBe(
      'From EUR 60,000 a year',
    );
    expect(payText({ min: 80, max: 80, currency: 'USD', period: null })).toBe('USD 80');
  });

  // Stored figures are always yearly (`normalizeComp`); `period` only says how the posting wrote them.
  it('T-852: a posting that quoted hourly pay is shown and compared as the yearly figure', () => {
    const hourly = { min: 104_000, max: 124_800, currency: 'USD', period: 'hour' } as const;
    expect(payText(hourly)).toBe('USD 104,000 to 124,800 a year');
    expect(yearlyPay(hourly)).toBe(124_800);
  });
});

describe('T-852 state in the address', () => {
  it('round-trips and ignores anything it does not know', () => {
    const s = parseFeedState({
      view: 'saved',
      sort: 'pay',
      pay: '100000',
      place: ' Austin ',
      work: 'remote',
      age: '7',
      page: '2',
      profile: 'p1',
      lane: 'manual',
    });
    expect(parseFeedState(query(feedSearch(s)))).toEqual(s);
    expect(
      parseFeedState({ view: 'x', sort: 'x', pay: '-1', work: 'x', age: 'soon', page: '0' }),
    ).toEqual(parseFeedState({}));
  });

  it('leaves defaults out of the address', () => {
    expect(feedSearch(state({ profile: 'p1' }))).toBe('profile=p1&lane=one_tap');
  });
});

describe('T-852 filters, sorting and paging', () => {
  const items = [
    item('low', { pay: { min: 50_000, max: 60_000, currency: 'USD', period: 'year' }, ageDays: 1 }),
    item('hourly', {
      pay: { min: 124_800, max: 145_600, currency: 'USD', period: 'hour' },
      ageDays: 20,
      workStyle: 'remote',
      location: null,
    }),
    item('none', { pay: null, ageDays: null }),
  ];
  const ids = (s: Partial<FeedState>) => applyFeed(items, state(s)).shown.map((i) => i.matchId);

  it('filters by yearly pay, place, work style and age', () => {
    expect(ids({ pay: 100_000 })).toEqual(['hourly']);
    expect(ids({ place: 'austin' })).toEqual(['low', 'none']);
    expect(ids({ work: 'remote' })).toEqual(['hourly']);
    expect(ids({ age: 7 })).toEqual(['low']);
  });

  it('never compares another currency as dollars', () => {
    const rupees = { min: null, max: 2_400_000, currency: 'INR', period: 'year' } as const;
    expect(yearlyPay(rupees)).toBeNull();
    expect(applyFeed([item('inr', { pay: rupees })], state({ pay: 200_000 })).total).toBe(0);
    expect(yearlyPay({ min: null, max: 104_000, currency: null, period: 'hour' })).toBe(104_000);
  });

  it('sorts by best (as ranked), newest or highest pay, unknowns last', () => {
    expect(ids({})).toEqual(['low', 'hourly', 'none']);
    expect(ids({ sort: 'newest' })).toEqual(['low', 'hourly', 'none']);
    expect(ids({ sort: 'pay' })).toEqual(['hourly', 'low', 'none']);
  });

  it('says which filter to loosen when nothing is left', () => {
    const r = applyFeed(items, state({ pay: 140_000, work: 'onsite' }));
    expect(r.total).toBe(0);
    expect(r.loosen).toBe('Loosen “Lowest pay” to see 2 jobs.');
    expect(applyFeed(items, state({ place: 'oslo', age: 1, pay: 200_000 })).loosen).toBe(
      'Clear the filters to see 3 jobs.',
    );
    expect(applyFeed([], state({ age: 1 })).loosen).toBeNull();
  });

  it('pages, and holds the page inside what exists', () => {
    const many = Array.from({ length: PAGE_SIZE + 3 }, (_, i) => item(String(i)));
    const last = applyFeed(many, state({ page: 9 }));
    expect([last.page, last.pages, last.shown.length, last.total]).toEqual([
      2,
      2,
      3,
      PAGE_SIZE + 3,
    ]);
  });
});

describe('T-830 AC 2: pay as the posting wrote it', () => {
  it('shows an hourly job by its hourly figures, with cents, not the computed yearly ones', () => {
    const hourly = {
      min: 52_000,
      max: 67_600,
      currency: 'USD',
      period: 'hour',
      original: { min: 25, max: 32.5 },
    } as const;
    expect(payText(hourly)).toBe('USD 25 to 32.5 an hour');
    expect(payText({ ...hourly, period: 'month', original: { min: 4_000, max: 5_000 } })).toBe(
      'USD 4,000 to 5,000 a month',
    );
  });
  it('keeps yearly pay yearly, also from a text read without original figures', () => {
    expect(payText({ min: 93_600, max: 124_800, currency: 'USD', period: 'hour' })).toBe(
      'USD 93,600 to 124,800 a year',
    );
    expect(
      payText({ min: 90_000, max: 110_000, currency: 'USD', period: 'year', original: null }),
    ).toBe('USD 90,000 to 110,000 a year');
  });
});
