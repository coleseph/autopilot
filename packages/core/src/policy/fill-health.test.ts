/** T-754 D16: when a fill switch closes itself. */
import { describe, expect, it } from 'vitest';
import { decideFillHealth, type FillHealthCounts } from './fill-health.js';

const base: FillHealthCounts = {
  audience: 'everyone',
  blocked: false,
  tagged: false,
  checksSinceOpen: 0,
  daySessions: 0,
  dayCheckSessions: 0,
  dayCheckPeople: 0,
  weekSessions: 0,
  weekCheckSessions: 0,
};
const d = (over: Partial<FillHealthCounts>) => decideFillHealth({ ...base, ...over });
const KEEP = { decision: 'keep' };
const close = (reason: string) => ({ decision: 'close', reason });

describe('T-754 AC 5: a fill switch closes itself when a site pushes back', () => {
  it('a closed switch is left alone, whatever the counts', () => {
    expect(d({ audience: 'nobody', blocked: true, tagged: true, checksSinceOpen: 9 })).toEqual(
      KEEP,
    );
  });

  it('the first block page or tagged application closes, for the owner and for everyone', () => {
    for (const audience of ['owner', 'everyone'] as const) {
      expect(d({ audience, blocked: true })).toEqual(close('block_page'));
      expect(d({ audience, tagged: true })).toEqual(close('tool_tagged'));
      expect(d({ audience, blocked: true, tagged: true })).toEqual(close('block_page'));
    }
  });

  it('for the owner, the second visible check after a fill closes', () => {
    expect(d({ audience: 'owner', checksSinceOpen: 1 })).toEqual(KEEP);
    expect(d({ audience: 'owner', checksSinceOpen: 2 })).toEqual(close('checks_owner'));
    // The rules for everyone do not apply to the owner's own pilot.
    expect(
      d({ audience: 'owner', checksSinceOpen: 1, weekSessions: 20, weekCheckSessions: 20 }),
    ).toEqual(KEEP);
  });

  it("for everyone, 3 people and 20% of the day's sessions close; one account cannot", () => {
    const day = { daySessions: 15, dayCheckSessions: 3, dayCheckPeople: 3 };
    expect(d(day)).toEqual(close('checks_everyone_day'));
    expect(d({ ...day, dayCheckPeople: 2 })).toEqual(KEEP);
    expect(d({ ...day, daySessions: 16 })).toEqual(KEEP); // 3 of 16 is under 20%
    // One person meeting many checks never closes the system for all by the day rule.
    expect(d({ daySessions: 10, dayCheckSessions: 10, dayCheckPeople: 1 })).toEqual(KEEP);
    // The owner rule is not applied to everyone.
    expect(d({ checksSinceOpen: 5 })).toEqual(KEEP);
  });

  it('for everyone, 10% of at least 20 sessions in a week closes', () => {
    expect(d({ weekSessions: 20, weekCheckSessions: 2 })).toEqual(close('checks_everyone_week'));
    expect(d({ weekSessions: 19, weekCheckSessions: 19 })).toEqual(KEEP);
    expect(d({ weekSessions: 21, weekCheckSessions: 2 })).toEqual(KEEP); // under 10%
    expect(d({ weekSessions: 200, weekCheckSessions: 20 })).toEqual(close('checks_everyone_week'));
  });

  it('counts that cannot be trusted decide nothing, but a block still closes', () => {
    const invalid = { decision: 'invalid_counts' };
    for (const bad of [Number.NaN, -1, 1.5, Number.POSITIVE_INFINITY])
      expect(d({ audience: 'owner', checksSinceOpen: bad }), String(bad)).toEqual(invalid);
    expect(d({ weekSessions: Number.NaN })).toEqual(invalid);
    expect(d({ weekSessions: Number.NaN, blocked: true })).toEqual(close('block_page'));
  });

  it('a day with no session never closes on its share, whatever the people count says', () => {
    expect(d({ daySessions: 0, dayCheckSessions: 0, dayCheckPeople: 3 })).toEqual(KEEP);
  });

  it('a quiet system stays open', () => {
    expect(d({ daySessions: 100, weekSessions: 500, weekCheckSessions: 3 })).toEqual(KEEP);
  });
});
