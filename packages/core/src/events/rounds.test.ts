import { describe, expect, it } from 'vitest';
import { mayBook, offerWindowMs, openToAllAt, roundAt, type EventTimes } from './rounds.js';

const H = 3_600_000;
const start = new Date('2027-03-15T17:00:00Z');
const e: EventTimes = {
  startsAt: start,
  endsAt: new Date(start.getTime() + 3 * H),
  bookingOpensAt: new Date(start.getTime() - 14 * 24 * H),
  round2OpensAt: new Date(start.getTime() - 7 * 24 * H),
  openToAllAt: null,
};
const at = (h: number) => new Date(start.getTime() + h * H);

describe('T-837 rounds', () => {
  it('moves through not open, round 1, round 2, open to all and closed', () => {
    expect(roundAt(e, at(-15 * 24))).toBe('not_open');
    expect(roundAt(e, at(-10 * 24))).toBe('round1');
    expect(roundAt(e, at(-5 * 24))).toBe('round2');
    expect(roundAt(e, at(-48))).toBe('open_to_all');
    expect(roundAt(e, at(-1))).toBe('open_to_all');
    expect(roundAt(e, at(3))).toBe('closed');
    expect(openToAllAt(e).getTime()).toBe(at(-48).getTime());
  });
  it('an event with no booking time is open from the start, and the open-to-all time can be set', () => {
    const open = { ...e, bookingOpensAt: null, round2OpensAt: null, openToAllAt: at(-6) };
    expect(roundAt(open, at(-100 * 24))).toBe('round1');
    expect(roundAt(open, at(-7))).toBe('round1');
    expect(roundAt(open, at(-6))).toBe('open_to_all');
  });
  it('caps a person at 3 in round 1 and at 6, two per employer, after that', () => {
    const r1 = at(-10 * 24);
    expect(mayBook(e, r1, { total: 2, withEmployer: 2 })).toEqual({ ok: true });
    expect(mayBook(e, r1, { total: 3, withEmployer: 0 })).toEqual({
      ok: false,
      refusal: 'person_cap',
    });
    const r2 = at(-5 * 24);
    expect(mayBook(e, r2, { total: 5, withEmployer: 1 })).toEqual({ ok: true });
    expect(mayBook(e, r2, { total: 5, withEmployer: 2 })).toEqual({
      ok: false,
      refusal: 'employer_cap',
    });
    expect(mayBook(e, r2, { total: 6, withEmployer: 0 })).toEqual({
      ok: false,
      refusal: 'person_cap',
    });
  });
  it('a longer talk counts as two places, and nothing opens before or after', () => {
    const r2 = at(-5 * 24);
    expect(mayBook(e, r2, { total: 5, withEmployer: 0 }, 2)).toEqual({
      ok: false,
      refusal: 'person_cap',
    });
    expect(mayBook(e, r2, { total: 0, withEmployer: 1 }, 2)).toEqual({
      ok: false,
      refusal: 'employer_cap',
    });
    expect(mayBook(e, at(-15 * 24), { total: 0, withEmployer: 0 })).toEqual({
      ok: false,
      refusal: 'not_open',
    });
    expect(mayBook(e, at(4), { total: 0, withEmployer: 0 })).toEqual({
      ok: false,
      refusal: 'closed',
    });
  });
});

describe('T-837 waitlist offer window', () => {
  const zone = 'America/New_York';
  it('is 12 hours when the start is over 48 hours away, 2 hours nearer, 10 minutes on the day', () => {
    expect(offerWindowMs(start, at(-72), zone)).toBe(12 * H);
    expect(offerWindowMs(start, at(-48), zone)).toBe(2 * H);
    expect(offerWindowMs(start, at(-30), zone)).toBe(2 * H);
    expect(offerWindowMs(start, at(-3), zone)).toBe(10 * 60_000);
  });
  it('is 10 minutes when the slot is under 4 hours away, also across midnight in the event zone', () => {
    // 11:50 PM in New York on the 14th, for a slot at 12:30 AM on the 15th (04:30 UTC): 40 minutes away.
    const slot = new Date('2027-03-15T04:30:00Z');
    const now = new Date('2027-03-15T03:50:00Z');
    expect(offerWindowMs(slot, now, zone)).toBe(10 * 60_000);
    // 7:00 PM on the 14th for the same slot is 5 hours 30 away and on another day: 2 hours.
    expect(offerWindowMs(slot, new Date('2027-03-14T23:00:00Z'), zone)).toBe(2 * H);
  });
  it('never runs past the start of the slot', () => {
    const slot = new Date('2027-03-15T04:30:00Z');
    expect(offerWindowMs(slot, new Date('2027-03-15T04:25:00Z'), zone)).toBe(5 * 60_000);
    expect(offerWindowMs(slot, new Date('2027-03-15T04:30:00Z'), zone)).toBe(0);
    expect(offerWindowMs(slot, new Date('2027-03-15T05:00:00Z'), zone)).toBe(0);
  });
  it('reads "the day" in the event zone, not in UTC', () => {
    // 17:00 UTC is 1:00 PM in New York on 15 March. 03:00 UTC on the 15th is still the 14th there.
    expect(offerWindowMs(start, new Date('2027-03-15T03:00:00Z'), zone)).toBe(2 * H);
    expect(offerWindowMs(start, new Date('2027-03-15T05:00:00Z'), zone)).toBe(10 * 60_000);
  });
});
