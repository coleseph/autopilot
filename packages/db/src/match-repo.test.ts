import { describe, expect, it } from 'vitest';
import { eligibilityFrom, yearsFromRoles } from './match-repo.js';

describe('eligibilityFrom', () => {
  it('reads yes/no answers and lets the profile sponsorship setting win', () => {
    const a = new Map([
      ['sponsorship_required', 'Yes'],
      ['export_control', 'no'],
      ['security_clearance', 'None'],
    ]);
    expect(eligibilityFrom(a, null)).toEqual({
      sponsorshipRequired: true,
      usPerson: false,
      clearance: 'none',
    });
    expect(eligibilityFrom(a, false).sponsorshipRequired).toBe(false);
  });

  it('derives sponsorship from "authorized without sponsorship" and leaves the rest unknown', () => {
    expect(eligibilityFrom(new Map([['work_auth_no_sponsorship', 'yes']]), null)).toEqual({
      sponsorshipRequired: false,
      usPerson: null,
      clearance: null,
    });
    expect(eligibilityFrom(new Map([['export_control', 'maybe']]), null).usPerson).toBeNull();
    expect(eligibilityFrom(new Map([['security_clearance', 'TS/SCI']]), null).clearance).toBe(
      'TS/SCI',
    );
  });
});

describe('yearsFromRoles', () => {
  const now = new Date('2026-01-01T00:00:00Z');
  it('merges overlapping roles and counts a current role to now', () => {
    expect(
      yearsFromRoles(
        [
          { start: '2016-01-01', end: '2020-01-01', isCurrent: false },
          { start: '2019-01-01', end: '2021-01-01', isCurrent: false },
          { start: '2022-01-01', end: null, isCurrent: true },
        ],
        now,
      ),
    ).toBe(9);
  });

  it('is null without dated roles', () => {
    expect(yearsFromRoles([{ start: null, end: null, isCurrent: false }], now)).toBeNull();
  });
});
