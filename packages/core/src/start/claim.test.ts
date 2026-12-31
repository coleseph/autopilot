import { FACT_KEYS, type StartFacts } from '@autopilot/contracts';
import { describe, expect, it } from 'vitest';
import { parseLocation } from '../preferences/location.js';
import { CLAIM_HOME, claimPlan, confirmsFacts, freeProfileName, type ClaimNames } from './claim.js';

const T = ['018f0000-0000-7000-8000-000000000001', '018f0000-0000-7000-8000-000000000002'] as const;
const P = '018f0000-0000-7000-8000-000000000003';
const said = <V>(value: V) => ({ value, origin: 'said' as const, confirmed: false });
const names: ClaimNames = {
  titles: new Map([
    [T[0], 'Nurse'],
    [T[1], 'Midwife'],
  ]),
  places: new Map([[P, { name: 'Austin', region: 'US-TX', lat: 30.2672, lon: -97.7431 }]]),
};
const plan = (facts: StartFacts, yes = {}) => claimPlan(facts, names, yes);

describe('T-869 what a claim writes', () => {
  it('T-869 AC 1: every fact has a home, so a new one cannot be forgotten', () => {
    expect(Object.keys(CLAIM_HOME).sort()).toEqual([...FACT_KEYS].sort());
  });

  it('turns an hourly pay into a yearly one and kilometres into miles', () => {
    const pay = (amount: number, period: 'hour' | 'year') =>
      plan({ titles: said([T[0]]), lowestPay: said({ amount, period, currency: 'USD' }) })
        ?.preferences.compFloor;
    expect(pay(50, 'hour')).toBe(104_000);
    expect(pay(90_000, 'year')).toBe(90_000);
    const miles = ([25, 50, 100, 160] as const).map(
      (radiusKm) =>
        plan({
          titles: said([T[0]]),
          where: said({ modes: ['onsite'], places: [{ placeId: P, radiusKm }], states: [] }),
        })?.preferences.locations[0]?.radiusMiles,
    );
    expect(miles).toEqual([16, 31, 62, 99]);
  });

  it('writes a place as the preferences form would', () => {
    const where = said({
      modes: ['onsite' as const],
      places: [{ placeId: P, radiusKm: 50 as const }],
      states: ['US-TX' as const, 'US-DC' as const],
    });
    expect(plan({ titles: said([T[0]]), where })?.preferences.locations).toEqual([
      { ...parseLocation('Austin, TX'), radiusMiles: 31 },
      { ...parseLocation('Texas'), radiusMiles: 25 },
      { ...parseLocation('District of Columbia'), radiusMiles: 25 },
    ]);
  });

  it('leaves out what has left the catalogue, and has no plan without a title', () => {
    const gone = '018f0000-0000-7000-8000-00000000000f';
    const some = plan({
      titles: said([gone, T[1]]),
      where: said({ modes: ['remote'], places: [{ placeId: gone, radiusKm: 25 }], states: [] }),
    });
    expect(some).toMatchObject({ profileName: 'Midwife', titleIds: [T[1]] });
    expect(some?.preferences.locations).toEqual([]);
    expect(some?.steps).toEqual(['titles', 'profile', 'targets']);
    expect(plan({ titles: said([gone]) })).toBeNull();
    expect(plan({ level: said('mid') })).toBeNull();
  });

  it('T-869 AC 5: gives an eligibility answer only for a yes of its own', () => {
    const facts: StartFacts = {
      titles: said([T[0]]),
      needsSponsorship: said(true),
      usPerson: said(false),
      clearance: { ...said('none' as const), confirmed: true },
    };
    expect(plan(facts)).toMatchObject({ answers: [], saved: ['titles'] });
    expect(
      plan(facts, { needsSponsorship: true, usPerson: false, clearance: 'none' }),
    ).toMatchObject({
      answers: [
        { intentKey: 'sponsorship_required', value: 'yes' },
        { intentKey: 'export_control', value: 'no' },
        { intentKey: 'security_clearance', value: 'None' },
      ],
      saved: ['titles', 'needsSponsorship', 'usPerson', 'clearance'],
    });
  });

  it('T-869 AC 5: a yes to something that was not said is no yes', () => {
    const facts: StartFacts = { needsSponsorship: said(true), clearance: said('held') };
    expect(confirmsFacts(facts, {})).toBe(true);
    expect(confirmsFacts(facts, { needsSponsorship: true, clearance: 'Secret' })).toBe(true);
    expect(confirmsFacts(facts, { needsSponsorship: false })).toBe(false);
    expect(confirmsFacts(facts, { usPerson: true })).toBe(false);
    expect(confirmsFacts(facts, { clearance: 'none' })).toBe(false);
    expect(confirmsFacts({ clearance: said('none') }, { clearance: 'Secret' })).toBe(false);
  });

  it('finds a free profile name of at most 80 characters', () => {
    expect(freeProfileName('Nurse', [])).toBe('Nurse');
    expect(freeProfileName('Nurse', ['nurse', 'Nurse 2'])).toBe('Nurse 3');
    const long = 'x'.repeat(80);
    expect(freeProfileName(long, [long])).toBe(`${'x'.repeat(78)} 2`);
  });
});
