import { describe, expect, it } from 'vitest';
import {
  capAllowance,
  HARD_DAILY_CEILING,
  HARD_WEEKLY_CEILING,
  PROFILE_DAILY_CAP_MAX,
} from './limits.js';

const zero = { day: 0, week: 0 };

describe('capAllowance', () => {
  it('is the minimum of profile remaining and user remaining', () => {
    expect(
      capAllowance({ dailyCap: 10, weeklyCap: 50 }, { day: 2, week: 5 }, { day: 20, week: 5 }),
    ).toEqual({
      day: 5,
      week: 45,
    });
  });
  it('adding profiles never raises the user allowance (S1)', () => {
    // Ten profiles each capped at 25 but the user already submitted 20 today: every profile sees 5.
    for (let i = 0; i < 10; i++) {
      const a = capAllowance({ dailyCap: 25, weeklyCap: 100 }, zero, { day: 20, week: 20 });
      expect(a.day).toBe(5);
    }
    expect(
      capAllowance({ dailyCap: 25, weeklyCap: 100 }, zero, { day: HARD_DAILY_CEILING, week: 0 })
        .day,
    ).toBe(0);
    expect(
      capAllowance({ dailyCap: 25, weeklyCap: 100 }, zero, { day: 0, week: HARD_WEEKLY_CEILING })
        .week,
    ).toBe(0);
  });
  it('a profile cap above the ceiling is clamped', () => {
    expect(capAllowance({ dailyCap: 999, weeklyCap: 999 }, zero, zero).day).toBe(
      PROFILE_DAILY_CAP_MAX,
    );
  });
  it('plan limits may only lower the ceilings', () => {
    const lower = { hardDaily: 5, hardWeekly: 20 };
    expect(capAllowance({ dailyCap: 25, weeklyCap: 100 }, zero, zero, lower)).toEqual({
      day: 5,
      week: 20,
    });
    const higher = { hardDaily: 500, hardWeekly: 5000 };
    expect(capAllowance({ dailyCap: 25, weeklyCap: 100 }, zero, zero, higher).day).toBe(25);
  });
  it('lowering a cap below current usage gives zero, not negative', () => {
    expect(
      capAllowance({ dailyCap: 2, weeklyCap: 10 }, { day: 4, week: 4 }, { day: 4, week: 4 }).day,
    ).toBe(0);
  });
});
