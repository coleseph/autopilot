import { lastFullWeekStart, type WeeklyFigures } from '@autopilot/db';
import { describe, expect, it } from 'vitest';
import { deadShare, deadShareAlarms, DEAD_SHARE_ALARM, DEAD_SHARE_MIN_BOARDS } from './report.js';

const figures = (dead: WeeklyFigures['dead']): WeeklyFigures => ({
  weekStart: '2026-12-21',
  added: {},
  rejected: {},
  duplicates: 0,
  moved: 0,
  dead,
  budget: {},
});

describe('the weekly report’s rules (T-971 D6)', () => {
  it('reports the last week that is over, Monday to Monday in UTC', () => {
    const iso = (d: string) => lastFullWeekStart(new Date(d)).toISOString();
    // Monday 2026-12-28, just after midnight: the week of the 21st is over.
    expect(iso('2026-12-28T00:00:01Z')).toBe('2026-12-21T00:00:00.000Z');
    // Any later day of that week reports the same week again.
    expect(iso('2026-12-31T17:00:00Z')).toBe('2026-12-21T00:00:00.000Z');
    expect(iso('2027-01-03T23:59:59Z')).toBe('2026-12-21T00:00:00.000Z');
    expect(iso('2027-01-04T00:00:00Z')).toBe('2026-12-28T00:00:00.000Z');
  });

  it('a ticket needs more than half dead in both weeks, and enough boards to judge', () => {
    expect(DEAD_SHARE_ALARM).toBe(0.5);
    const bad = figures({
      homepage: { accepted: 20, dead: 11 },
      common_crawl: { accepted: 40, dead: 4 },
    });
    expect(deadShareAlarms(bad, bad)).toEqual([{ finder: 'homepage', ratio: 0.55 }]);
    // One bad week is not two.
    expect(deadShareAlarms(bad, figures({ homepage: { accepted: 20, dead: 10 } }))).toEqual([]);
    expect(deadShareAlarms(bad, null)).toEqual([]);
    expect(deadShareAlarms(bad, figures({}))).toEqual([]);
    // Exactly half is not above half.
    const half = figures({ homepage: { accepted: 20, dead: 10 } });
    expect(deadShareAlarms(half, half)).toEqual([]);
    // Too few boards prove nothing, however many are dead.
    const few = figures({ homepage: { accepted: DEAD_SHARE_MIN_BOARDS - 1, dead: 9 } });
    expect(deadShare(few, 'homepage')).toBeNull();
    expect(deadShareAlarms(few, few)).toEqual([]);
  });
});
