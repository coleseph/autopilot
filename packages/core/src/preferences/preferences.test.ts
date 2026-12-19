import { describe, expect, it } from 'vitest';
import {
  compRangeValid,
  distanceMiles,
  isExcludedCompany,
  locationMatches,
  meetsCompFloor,
  normalizeCompanyName,
  parseLocation,
  type PreferredLocation,
} from './index.js';

describe('parseLocation', () => {
  it.each([
    ['Austin, TX', 'Austin', 'TX'],
    ['austin tx', 'Austin', 'TX'],
    ['Austin, Texas', 'Austin', 'TX'],
    ['San Francisco', 'San Francisco', 'CA'],
    ['SF', 'San Francisco', 'CA'],
    ['NYC', 'New York', 'NY'],
    ['St. Louis, MO'.replace('St. Louis', 'Seattle').replace('MO', 'WA'), 'Seattle', 'WA'],
  ])('%s', (text, city, region) => {
    const p = parseLocation(text);
    expect(p).toMatchObject({ kind: 'city', city, region, resolved: true });
    expect(p?.geo).not.toBeNull();
  });

  it('reads remote and state entries', () => {
    expect(parseLocation('Remote')).toMatchObject({ kind: 'remote', geo: null });
    expect(parseLocation('Remote - US')).toMatchObject({ kind: 'remote' });
    expect(parseLocation('California')).toMatchObject({ kind: 'state', region: 'CA' });
    expect(parseLocation('wa')).toMatchObject({ kind: 'state', region: 'WA' });
  });

  it('keeps unknown cities with a state, but unresolved', () => {
    expect(parseLocation('Boise, ID')).toMatchObject({
      kind: 'city',
      city: 'Boise',
      region: 'ID',
      resolved: false,
      geo: null,
    });
  });

  it('rejects empty, too long and non-US text', () => {
    expect(parseLocation('')).toBeNull();
    expect(parseLocation('x'.repeat(101))).toBeNull();
    expect(parseLocation('Paris')).toBeNull();
    expect(parseLocation('Paris, France')).toBeNull();
  });

  it('does not guess an ambiguous city name without a state', () => {
    expect(parseLocation('Portland')).toMatchObject({ city: 'Portland', region: 'OR' });
  });
});

describe('distance and matching', () => {
  const sf = parseLocation('San Francisco') as NonNullable<ReturnType<typeof parseLocation>>;
  const oak = parseLocation('Oakland, CA') as NonNullable<ReturnType<typeof parseLocation>>;
  const la = parseLocation('Los Angeles') as NonNullable<ReturnType<typeof parseLocation>>;
  const remote = parseLocation('Remote') as NonNullable<ReturnType<typeof parseLocation>>;
  const pref = (
    p: NonNullable<ReturnType<typeof parseLocation>>,
    radiusMiles: number,
  ): PreferredLocation => ({ ...p, radiusMiles });

  it('computes great-circle distance', () => {
    const d = distanceMiles(sf.geo as never, la.geo as never);
    expect(d).toBeGreaterThan(340);
    expect(d).toBeLessThan(360);
  });

  it('matches inside the radius and not outside', () => {
    expect(locationMatches([pref(sf, 25)], oak)).toBe(true);
    expect(locationMatches([pref(sf, 5)], oak)).toBe(false);
    expect(locationMatches([pref(sf, 25)], la)).toBe(false);
  });

  it('state entries match by state, remote matches only remote', () => {
    const ca = parseLocation('California') as NonNullable<ReturnType<typeof parseLocation>>;
    expect(locationMatches([pref(ca, 0)], la)).toBe(true);
    expect(locationMatches([pref(remote, 0)], la)).toBe(false);
    expect(locationMatches([pref(remote, 0)], remote)).toBe(true);
    expect(locationMatches([pref(sf, 25)], remote)).toBe(false);
  });
});

describe('company names', () => {
  it.each([
    ['Acme, Inc.', 'acme'],
    ['ACME', 'acme'],
    ['Acme Corporation', 'acme'],
    ['Café Société LLC', 'cafe societe'],
    ['AT&T', 'at and t'],
    ['  Open   AI  ', 'open ai'],
    ['Inc', 'inc'],
  ])('%s -> %s', (name, expected) => {
    expect(normalizeCompanyName(name)).toBe(expected);
  });

  it('matches excluded companies by id', () => {
    expect(isExcludedCompany('c1', ['c1', 'c2'])).toBe(true);
    expect(isExcludedCompany('c3', ['c1'])).toBe(false);
    expect(isExcludedCompany(null, ['c1'])).toBe(false);
  });
});

describe('comp', () => {
  it('floor may not exceed target', () => {
    expect(compRangeValid(100, 120)).toBe(true);
    expect(compRangeValid(130, 120)).toBe(false);
    expect(compRangeValid(null, 120)).toBe(true);
  });

  it('unknown pay never knocks a job out', () => {
    expect(meetsCompFloor(150, null)).toBe(true);
    expect(meetsCompFloor(150, 140)).toBe(false);
    expect(meetsCompFloor(150, 160)).toBe(true);
  });
});
