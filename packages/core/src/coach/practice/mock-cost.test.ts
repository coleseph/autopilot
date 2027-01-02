import { describe, expect, it } from 'vitest';
import { callAllowed, mockCost, speechAllowed, usd } from './mock-cost.js';
import { MOCK_LIMITS, MOCK_MINUTES } from './mock-plan.js';

describe('what one practice interview can cost (T-848 D8)', () => {
  it('matches the table of the design for 15, 30 and 45 minutes', () => {
    const rows = MOCK_MINUTES.map((m) => {
      const c = mockCost(m);
      return [
        c.calls,
        c.speechMinutes,
        usd(c.modelExpected),
        usd(c.modelCeiling),
        usd(c.speechCeiling),
        usd(c.totalCeiling),
      ];
    });
    expect(rows).toEqual([
      [7, 10, '$0.05', '$0.14', '$0.24', '$0.38'],
      [14, 20, '$0.10', '$0.28', '$0.48', '$0.76'],
      [20, 30, '$0.14', '$0.40', '$0.72', '$1.12'],
    ]);
  });

  it('counts a call for every turn and every answer judged again, and refuses the one over the limit', () => {
    for (const m of MOCK_MINUTES) {
      const limit = MOCK_LIMITS[m];
      const calls = limit.turns + limit.followUps;
      expect(callAllowed(m, calls - 1)).toBe(true);
      expect(callAllowed(m, calls)).toBe(false);
      expect(mockCost(m).calls).toBe(calls);
    }
  });

  it('ends speech at the minutes of the session', () => {
    expect(speechAllowed(30, 20 * 60 - 1)).toBe(true);
    expect(speechAllowed(30, 20 * 60)).toBe(false);
  });
});
