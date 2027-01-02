/**
 * Booking rounds and the waitlist offer window (docs/design/T-835.md 4.2). Deterministic and pure:
 * the database enforces the same caps in the booking definer (part 3b), and a test compares them.
 *
 * Round 1 opens at `booking_opens_at`. Round 2 opens at `round2_opens_at`. At `open_to_all_at`
 * (48 hours before the start when it is not set) every unfilled slot opens to everyone registered.
 * A null `booking_opens_at` means there is no round 1 delay: booking is open from the start.
 */
import { dayInZone } from '@autopilot/contracts';

export type BookingRound = 'not_open' | 'round1' | 'round2' | 'open_to_all' | 'closed';

export interface EventTimes {
  readonly startsAt: Date;
  readonly endsAt: Date;
  readonly bookingOpensAt: Date | null;
  readonly round2OpensAt: Date | null;
  readonly openToAllAt: Date | null;
}

const HOUR = 3_600_000;

/** The moment every unfilled slot opens to everyone registered. */
export function openToAllAt(e: EventTimes): Date {
  return e.openToAllAt ?? new Date(e.startsAt.getTime() - 48 * HOUR);
}

export function roundAt(e: EventTimes, now: Date): BookingRound {
  const t = now.getTime();
  if (t >= e.endsAt.getTime()) return 'closed';
  if (t >= openToAllAt(e).getTime()) return 'open_to_all';
  if (e.round2OpensAt !== null && t >= e.round2OpensAt.getTime()) return 'round2';
  if (e.bookingOpensAt === null || t >= e.bookingOpensAt.getTime()) return 'round1';
  return 'not_open';
}

export interface BookingCaps {
  /** Bookings one person may hold at the event. A longer talk counts as two. */
  readonly total: number;
  /** Bookings with one employer; null when the round sets no such limit. */
  readonly perEmployer: number | null;
}

/** Round 1: 3 each. From round 2 on: 6, with 2 per employer (T-976's numbers). */
export const ROUND_CAPS: Readonly<Record<'round1' | 'round2' | 'open_to_all', BookingCaps>> = {
  round1: { total: 3, perEmployer: null },
  round2: { total: 6, perEmployer: 2 },
  open_to_all: { total: 6, perEmployer: 2 },
};

export type BookRefusal = 'not_open' | 'closed' | 'person_cap' | 'employer_cap';

/** Whether one more booking is allowed now; `counts` are the person's bookings so far. */
export function mayBook(
  e: EventTimes,
  now: Date,
  counts: { readonly total: number; readonly withEmployer: number },
  places = 1,
): { readonly ok: true } | { readonly ok: false; readonly refusal: BookRefusal } {
  const round = roundAt(e, now);
  if (round === 'not_open' || round === 'closed') return { ok: false, refusal: round };
  const caps = ROUND_CAPS[round];
  if (counts.total + places > caps.total) return { ok: false, refusal: 'person_cap' };
  if (caps.perEmployer !== null && counts.withEmployer + places > caps.perEmployer)
    return { ok: false, refusal: 'employer_cap' };
  return { ok: true };
}

/**
 * How long a waitlist offer lasts, measured from the slot's own start: 12 hours when it is over 48
 * hours away, 2 hours when it is nearer, and 10 minutes when it is on the calendar day of the slot
 * (in the event's own zone) or less than 4 hours away. No offer runs past the slot's start, so an
 * offer made at 11:50 PM for a slot at 12:30 AM lasts 40 minutes and the next person is asked then.
 */
export function offerWindowMs(slotStartsAt: Date, now: Date, eventZone: string): number {
  const away = slotStartsAt.getTime() - now.getTime();
  const near = dayInZone(now, eventZone) === dayInZone(slotStartsAt, eventZone) || away < 4 * HOUR;
  const window = near ? 10 * 60_000 : away > 48 * HOUR ? 12 * HOUR : 2 * HOUR;
  return Math.max(0, Math.min(window, away));
}
