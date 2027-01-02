import { describe, expect, it } from 'vitest';
import {
  loosenCountText,
  loosenHint,
  loosenOptions,
  parseSearch,
  roleAgeText,
  rolePayText,
  roleWhere,
  searchFiltersActive,
  searchHref,
  SPONSORSHIP_TEXT,
} from './search.js';

describe('parseSearch (T-962)', () => {
  it('reads the filters from the address', () => {
    const q = parseSearch({
      q: 'welder',
      remote: 'remote',
      minPay: '100000',
      postedWithin: '7',
      sort: 'newest',
    });
    expect(q).toEqual({
      q: 'welder',
      remote: ['remote'],
      minPay: 100000,
      postedWithin: 7,
      sort: 'newest',
    });
  });

  it('drops only the bad value, never the whole search', () => {
    const q = parseSearch({
      q: 'welder',
      minPay: 'lots',
      postedWithin: '5',
      sort: 'random',
      cursor: '<script>',
    });
    expect(q).toEqual({ q: 'welder' });
  });

  it('keeps place and radius together or neither', () => {
    expect(parseSearch({ radiusKm: '50' })).toEqual({});
    expect(parseSearch({ place: '0190a8f2-0000-7000-8000-000000000001' })).toEqual({});
    expect(
      parseSearch({ place: '0190a8f2-0000-7000-8000-000000000001', radiusKm: '50' }),
    ).toMatchObject({ radiusKm: 50 });
  });
});

describe('searchHref', () => {
  it('round-trips and puts the cursor only where asked', () => {
    const q = parseSearch({ q: 'a b', remote: ['remote', 'hybrid'] });
    const href = searchHref('/jobs?view=all', q, { cursor: 'abc' });
    expect(href).toBe('/jobs?view=all&q=a%20b&remote=remote&remote=hybrid&cursor=abc');
    expect(searchHref('/jobs?view=all', { ...q, cursor: 'abc' })).not.toContain('cursor');
    expect(searchHref('/jobs?view=all', {})).toBe('/jobs?view=all');
  });
  it('knows when a filter besides the words is on', () => {
    expect(searchFiltersActive({ q: 'x' })).toBe(false);
    expect(searchFiltersActive({ minPay: 5 })).toBe(true);
  });
});

describe('words', () => {
  const pay = (over: object) => ({
    min: 100000,
    max: 120000,
    currency: 'USD',
    source: 'ats' as const,
    period: 'year' as const,
    original: null,
    ...over,
  });
  it('says pay not given, never a guess', () => {
    expect(rolePayText(null)).toBe('Pay not given');
    expect(rolePayText(pay({ min: null, max: null }))).toBe('Pay not given');
  });
  it('shows yearly, hourly and one-sided pay as written', () => {
    expect(rolePayText(pay({}))).toBe('USD 100,000 to 120,000 a year');
    expect(rolePayText(pay({ period: 'hour', original: { min: 40.5, max: 50 } }))).toBe(
      'USD 40.5 to 50 an hour',
    );
    expect(rolePayText(pay({ max: null }))).toBe('From USD 100,000 a year');
    expect(rolePayText(pay({ min: null, currency: null }))).toBe('Up to 120,000 a year');
    expect(rolePayText(pay({ min: 90000, max: 90000 }))).toBe('USD 90,000 a year');
  });
  it('gives the age from the earliest listing', () => {
    const now = new Date('2027-01-10T00:00:00Z');
    expect(roleAgeText('2027-01-10T00:00:00Z', now)).toBe('Listed today');
    expect(roleAgeText('2027-01-09T00:00:00Z', now)).toBe('Listed 1 day ago');
    expect(roleAgeText('2027-01-05T00:00:00Z', now)).toBe('Listed 5 days ago');
  });
  it('states what the posting says about visas, silence included', () => {
    expect(SPONSORSHIP_TEXT.unknown).toMatch(/does not say/);
  });
  it('joins places and work style', () => {
    const base = { locations: ['Austin, TX'], remoteType: 'hybrid' } as never;
    expect(roleWhere(base)).toBe('Austin, TX · Hybrid');
    expect(roleWhere({ locations: [], remoteType: null } as never)).toBe('Place not given');
  });
  it('names the filter to loosen', () => {
    expect(loosenHint({ minPay: 1 })).toMatch(/lower pay/);
    expect(loosenHint({ postedWithin: 1 })).toMatch(/longer/);
    expect(loosenHint({ sponsorship: 'stated_yes' })).toMatch(/visa/);
    expect(loosenHint({ remote: ['remote'] })).toMatch(/work styles/);
    expect(loosenHint({})).toMatch(/words/);
  });
});

describe('safeLink', () => {
  it('keeps an https address and nothing else', async () => {
    const { safeLink } = await import('./search.js');
    expect(safeLink('https://acme.test/jobs/1')).toBe('https://acme.test/jobs/1');
    for (const bad of [
      'javascript:alert(1)',
      'http://acme.test',
      'https://u:p@acme.test',
      'nope',
      null,
    ])
      expect(safeLink(bad)).toBeNull();
  });
});

describe('T-962 loosen options', () => {
  const ok = (results: number, next: string | null) => ({
    ok: true as const,
    value: { results: Array.from({ length: results }, () => ({})), next },
  });

  it('counts each filter that is on with a real search without it, and drops one that would give nothing', async () => {
    const call = (() => Promise.resolve(ok(0, null))) as never;
    expect(await loosenOptions(call, { q: 'data' })).toEqual([]);
    const counts = [ok(7, null), ok(50, 'c'), ok(0, null)];
    let i = 0;
    const call2 = (() => Promise.resolve(counts[i++])) as never;
    const out = await loosenOptions(call2, { minPay: 100000, remote: ['remote'], postedWithin: 7 });
    expect(out.map((o) => [o.count, o.more])).toEqual([
      [7, false],
      [50, true],
    ]);
    expect(out.map((o) => o.key)).toEqual(['minPay', 'postedWithin']);
    expect(out[0]?.query).toEqual({ remote: ['remote'], postedWithin: 7 });
  });

  it('shows no number when the count could not be read', async () => {
    const call = (() => Promise.resolve({ ok: false, reason: 'unavailable' })) as never;
    const out = await loosenOptions(call, { sponsorship: 'stated_yes' });
    expect(out).toHaveLength(1);
    expect(out[0]?.count).toBeNull();
    expect(loosenCountText({ count: null, more: false })).toBe('');
    expect(loosenCountText({ count: 1, more: false })).toBe('1 job');
    expect(loosenCountText({ count: 50, more: true })).toBe('at least 50 jobs');
  });
});
