import type { GuestOffer } from '@autopilot/contracts';
import { describe, expect, it } from 'vitest';
import { claimFromForm, eligibilityRows, factRows } from './keep-view.js';

const NONE: GuestOffer = {
  seen: 's1',
  account: 'nurse@example.test',
  hasProfile: false,
  atProfileLimit: false,
  titles: [],
  level: null,
  where: null,
  lowestPay: null,
  workType: null,
  needsSponsorship: null,
  usPerson: null,
  clearance: null,
};
const form = (entries: Record<string, string>) => {
  const f = new FormData();
  for (const [k, v] of Object.entries(entries)) f.append(k, v);
  return f;
};

describe('the keep page in words (T-869 D2)', () => {
  it('T-869 AC 3: shows every fact, so nothing unseen can be saved', () => {
    const id = '0190f000-0000-7000-8000-0000000000a1';
    expect(factRows(NONE)).toEqual([]);
    expect(
      factRows({
        ...NONE,
        titles: [{ id, name: 'Registered Nurse' }],
        level: 'senior',
        where: {
          modes: ['onsite', 'hybrid'],
          places: [{ id, name: 'Austin, TX', radiusKm: 50 }],
          states: ['Vermont', 'Maine'],
        },
        lowestPay: { amount: 85_000, period: 'year', currency: 'USD' },
        workType: ['permanent', 'contract'],
      }),
    ).toEqual([
      { label: 'Job title', text: 'Registered Nurse' },
      { label: 'Level', text: 'Senior' },
      { label: 'Where you work', text: 'On-site, Hybrid' },
      { label: 'Near', text: 'Austin, TX (within 31 miles)' },
      { label: 'Anywhere in', text: 'Vermont, Maine' },
      { label: 'Lowest pay', text: '$85,000 a year' },
      { label: 'Kind of work', text: 'Permanent, Contract' },
    ]);
  });

  it('T-869 AC 5: each eligibility answer has its own yes, and a held clearance asks which', () => {
    const rows = eligibilityRows({
      ...NONE,
      needsSponsorship: { value: false, saved: false },
      usPerson: { value: true, saved: true },
      clearance: { value: 'held', saved: false },
    });
    expect(rows.map((r) => [r.name, r.saved, r.options.map((o) => o.value)])).toEqual([
      ['needsSponsorship', false, ['no']],
      ['usPerson', true, ['yes']],
      ['clearance', false, ['Public Trust', 'Secret', 'Top Secret', 'Top Secret/SCI']],
    ]);
    const none = eligibilityRows({ ...NONE, clearance: { value: 'none', saved: false } });
    expect(none[0]?.options).toEqual([{ value: 'none', label: 'Yes, save this answer' }]);
  });

  it('T-869 AC 5: the form sends only what was ticked', () => {
    expect(claimFromForm(form({ seen: 's1' }))).toEqual({ seen: 's1', eligibility: {} });
    expect(
      claimFromForm(form({ seen: 's1', needsSponsorship: 'no', usPerson: 'on', clearance: '' })),
    ).toEqual({ seen: 's1', eligibility: { needsSponsorship: false } });
    expect(claimFromForm(form({ seen: 's1', clearance: 'Secret' }))?.eligibility).toEqual({
      clearance: 'Secret',
    });
    expect(claimFromForm(form({}))).toBeNull();
  });
});
