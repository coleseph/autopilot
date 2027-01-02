import { START_LEVELS, yearlyPay, type StartFacts, type StartPay } from '@autopilot/contracts';
import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { countStart, fitsNow, type PayBucket, type StartClass } from './count.js';
import { possibleWidenings } from './state.js';
import { countRoles, role } from './roles.fixtures.js';
import type { StartRole } from './table.js';

const T1 = '018f0000-0000-7000-8000-000000000001';
const T2 = '018f0000-0000-7000-8000-000000000002';
const PLACE = '018f0000-0000-7000-8000-0000000000aa';
const WISH: StartPay = { amount: 150_000, period: 'year', currency: 'USD' };
const fact = <V>(value: V) => ({ value, origin: 'tapped', confirmed: true }) as const;

const cls = (over: Partial<StartClass> = {}): StartClass => ({
  titleId: T1,
  level: null,
  workType: null,
  refusesSponsor: false,
  needsUsPerson: false,
  needsClearance: false,
  mode: 'remote',
  remoteUs: true,
  inUs: true,
  inState: false,
  ring: 'out',
  pay: 'none',
  n: 1,
  ...over,
});

const remote = (extra: Partial<StartFacts> = {}): StartFacts => ({
  titles: fact([T1]),
  where: fact({ modes: ['remote' as const], places: [], states: [] }),
  ...extra,
});

describe('T-865 D5 countStart', () => {
  it('counts a class by judge: fits, depends on one or two facts, or out', () => {
    const classes = [
      cls({ level: 'mid', n: 10 }),
      cls({ level: 'staff', n: 4 }),
      cls({ level: 'staff', refusesSponsor: true, n: 3 }),
      cls({ level: 'mid', needsClearance: true, n: 2 }),
    ];
    const c = countStart(classes, remote({ level: fact('mid') }), []);
    expect(c).toMatchObject({ fits: 10, depends: 2, undecided: { clearance: 2 } });
    const unknown = countStart(classes, remote(), []);
    expect(unknown).toMatchObject({
      fits: 10,
      depends: 9,
      undecided: { level: 4, 'level+needsSponsorship': 3, clearance: 2 },
    });
  });

  it('leaves out a class of another title, and one that is not where the visitor looks', () => {
    const classes = [
      cls({ n: 5 }),
      cls({ titleId: T2, n: 7 }),
      cls({ mode: 'onsite', ring: 'inner', n: 11 }),
      cls({ mode: 'remote', remoteUs: false, n: 13 }),
    ];
    expect(countStart(classes, remote(), []).fits).toBe(5);
  });

  it('places an on-site or hybrid role by the inner circle, a chosen state, or the US with no place named', () => {
    const where = (modes: ('onsite' | 'hybrid')[], named: boolean): StartFacts => ({
      titles: fact([T1]),
      where: fact({
        modes,
        places: named ? [{ placeId: PLACE, radiusKm: 50 as const }] : [],
        states: [],
      }),
    });
    const classes = [
      cls({ mode: 'onsite', ring: 'inner', n: 1 }),
      cls({ mode: 'onsite', ring: 'outer', n: 2 }),
      cls({ mode: 'onsite', inState: true, n: 4 }),
      cls({ mode: 'hybrid', ring: 'inner', n: 8 }),
      cls({ mode: 'onsite', n: 16 }),
    ];
    expect(countStart(classes, where(['onsite'], true), []).fits).toBe(5);
    expect(countStart(classes, where(['onsite', 'hybrid'], true), []).fits).toBe(13);
    expect(countStart(classes, where(['onsite'], false), []).fits).toBe(23);
  });

  it('T-865 AC 1: stated pay is counted in fitsStatingPay, and a wish fails what tops out below it', () => {
    const classes = [
      cls({ pay: 'wish', n: 3 }),
      cls({ pay: 'lowered', n: 5 }),
      cls({ pay: 'below', n: 7 }),
      cls({ pay: 'none', n: 11 }),
    ];
    const c = countStart(classes, remote({ lowestPay: fact(WISH) }), []);
    expect(c).toMatchObject({ fits: 14, fitsStatingPay: 3 });
  });

  it('T-865 AC 4: a widening adds the roles that fit with it and not now, and nothing else', () => {
    const lower = { amount: 135_000, period: 'year' as const, currency: 'USD' as const };
    const classes = [
      cls({ pay: 'wish', n: 3 }),
      cls({ pay: 'lowered', n: 5 }),
      cls({ pay: 'below', n: 7 }),
      cls({ mode: 'hybrid', ring: 'inner', n: 100 }),
      cls({ titleId: T2, n: 1000 }),
    ];
    const widenings = [
      { kind: 'lower_pay' as const, pay: lower },
      { kind: 'add_hybrid' as const },
      { kind: 'similar_titles' as const, titles: [T2] },
    ];
    const c = countStart(classes, remote({ lowestPay: fact(WISH) }), widenings);
    expect(c.fits).toBe(3);
    expect(c.widenings.map((w) => [w.offer.kind, w.adds])).toEqual([
      ['lower_pay', 5],
      // Not asked in a place, so on-site and hybrid need `inUs` and no ring: 100 hybrid roles only fit with a place.
      ['add_hybrid', 100],
      ['similar_titles', 1000],
    ]);
  });

  it('takes the widenings that possibleWidenings offers', () => {
    const facts = remote({ lowestPay: fact(WISH) });
    const offers = possibleWidenings(facts, [T2]);
    const c = countStart([cls({ pay: 'wish' })], facts, offers);
    expect(c.widenings.map((w) => w.offer.kind)).toEqual(offers.map((o) => o.kind));
  });
});

const BUCKETS: PayBucket[] = ['none', 'wish', 'lowered', 'below'];
const classArb = fc.record({
  titleId: fc.constantFrom(T1, T2),
  level: fc.constantFrom(null, 'intern', ...START_LEVELS),
  workType: fc.constantFrom(null, 'permanent', 'contract', 'temporary', 'internship'),
  refusesSponsor: fc.boolean(),
  needsUsPerson: fc.boolean(),
  needsClearance: fc.boolean(),
  mode: fc.constantFrom('remote' as const),
  remoteUs: fc.constant(true),
  inUs: fc.constant(true),
  inState: fc.constant(false),
  ring: fc.constant('out' as const),
  pay: fc.constantFrom(...BUCKETS),
  n: fc.integer({ min: 1, max: 40 }),
});

describe('T-865 AC 1: the count equals a count role by role', () => {
  it('property: remote classes of the visitor title are counted as `judge` counts the expanded roles', async () => {
    const factsArb = fc.record({
      level: fc.option(fc.constantFrom(...START_LEVELS), { nil: undefined }),
      sponsor: fc.option(fc.boolean(), { nil: undefined }),
      us: fc.option(fc.boolean(), { nil: undefined }),
      clearance: fc.option(fc.constantFrom('none' as const, 'held' as const), { nil: undefined }),
      pay: fc.boolean(),
    });
    await fc.assert(
      fc.property(fc.array(classArb, { maxLength: 40 }), factsArb, (classes, f) => {
        const facts = remote({
          ...(f.level ? { level: fact(f.level) } : {}),
          ...(f.sponsor === undefined ? {} : { needsSponsorship: fact(f.sponsor) }),
          ...(f.us === undefined ? {} : { usPerson: fact(f.us) }),
          ...(f.clearance ? { clearance: fact(f.clearance) } : {}),
          ...(f.pay ? { lowestPay: fact(WISH) } : {}),
        });
        const roles: StartRole[] = classes
          .filter((c) => c.titleId === T1)
          .flatMap((c) =>
            Array.from({ length: c.n }, () =>
              role({
                level: c.level,
                workType: c.workType,
                refusesSponsorship: c.refusesSponsor,
                needsUsPerson: c.needsUsPerson,
                needsClearance: c.needsClearance,
                payTopYearly: c.pay === 'none' ? null : c.pay === 'wish' ? yearlyPay(WISH) : 0,
                payCurrency: c.pay === 'none' ? null : 'USD',
              }),
            ),
          );
        const want = countRoles(roles, facts);
        const got = countStart(classes, facts, []);
        expect(got.fits).toBe(want.fits);
        expect(got.depends).toBe(want.depends);
        expect(got.undecided).toEqual(want.undecided);
      }),
      { numRuns: 200 },
    );
  });
});

describe('T-865 D6 fitsNow', () => {
  it('says yes exactly where countStart counts the role as fitting', () => {
    const facts = remote({ level: fact('mid') });
    const roles = [
      cls({ level: 'mid' }),
      cls({ level: 'staff' }),
      cls({ level: 'mid', needsClearance: true }),
      cls({ titleId: T2, level: 'mid' }),
      cls({ level: 'mid', mode: 'onsite', ring: 'inner' }),
      cls({ level: null }),
    ];
    for (const r of roles) {
      expect(fitsNow(r, facts, [])).toBe(countStart([r], facts, []).fits === 1);
    }
    expect(roles.filter((r) => fitsNow(r, facts, []))).toHaveLength(2);
  });
});
