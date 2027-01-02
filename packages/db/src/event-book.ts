/**
 * Booking a slot at an event and the waitlist (T-837 part 3b, docs/design/T-835.md 4.2). Every write
 * is a candidate definer function: the app role holds SELECT only on the tables. A refusal is a
 * closed code from the function's exception text.
 */
import { sql } from 'drizzle-orm';
import type { Tx } from './tx.js';

export const BOOK_REFUSALS = [
  'no_such_slot',
  'not_registered',
  'slot_taken',
  'slot_open',
  'not_open',
  'closed',
  'person_cap',
  'employer_cap',
  'overlap',
  'no_offer',
] as const;
export type BookRefusal = (typeof BOOK_REFUSALS)[number];

export class EventBookError extends Error {
  constructor(readonly refusal: BookRefusal) {
    super(refusal);
  }
}

function refusalOf(e: unknown): BookRefusal | null {
  const cause = (e as { cause?: { message?: string } }).cause?.message ?? '';
  const text = `${cause} ${(e as { message?: string }).message ?? ''}`;
  return BOOK_REFUSALS.find((r) => text.includes(r)) ?? null;
}

async function one<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (e) {
    const r = refusalOf(e);
    if (r !== null) throw new EventBookError(r);
    throw e;
  }
}

export interface SlotView {
  readonly slotId: string;
  readonly startsAt: Date;
  readonly employer: string;
  /** What the slot means for this person: open, mine, my_offer, waiting or full. */
  readonly status: string;
  readonly bookingId: string | null;
  readonly entryId: string | null;
}

type SlotRow = {
  slot_id: string;
  starts_at: string;
  employer: string;
  status: string;
  booking_id: string | null;
  entry_id: string | null;
};

/** The slots of an event as this person may see them; empty unless they are registered. */
export async function listEventSlots(tx: Tx, eventId: string): Promise<SlotView[]> {
  const res = await tx.execute<SlotRow>(sql`SELECT * FROM event_slots_view(${eventId}::uuid)`);
  return res.rows.map((r) => ({
    slotId: r.slot_id,
    startsAt: new Date(r.starts_at),
    employer: r.employer,
    status: r.status,
    bookingId: r.booking_id,
    entryId: r.entry_id,
  }));
}

const idOf = (rows: { id: string | null }[]): string => {
  const id = rows[0]?.id;
  if (id === null || id === undefined) throw new EventBookError('no_offer');
  return id;
};

/** Books a free slot for the current user; returns the booking id. */
export const bookSlot = (tx: Tx, slotId: string): Promise<string> =>
  one(async () =>
    idOf((await tx.execute<{ id: string }>(sql`SELECT event_book(${slotId}::uuid) AS id`)).rows),
  );

/** Cancels one of the current user's bookings and offers the place on; false when there was none. */
export async function cancelBooking(tx: Tx, bookingId: string): Promise<boolean> {
  const res = await tx.execute<{ done: boolean }>(
    sql`SELECT event_cancel_booking(${bookingId}::uuid) AS done`,
  );
  return res.rows[0]?.done === true;
}

/** Joins the queue for a full slot; returns the entry id (the same one again if already waiting). */
export const joinWaitlist = (tx: Tx, slotId: string): Promise<string> =>
  one(async () =>
    idOf(
      (await tx.execute<{ id: string }>(sql`SELECT event_waitlist_join(${slotId}::uuid) AS id`))
        .rows,
    ),
  );

/** Leaves the queue, or declines an offer; false when there was no live entry. */
export async function leaveWaitlist(tx: Tx, entryId: string): Promise<boolean> {
  const res = await tx.execute<{ done: boolean }>(
    sql`SELECT event_waitlist_leave(${entryId}::uuid) AS done`,
  );
  return res.rows[0]?.done === true;
}

/** Books the slot that was offered; null when the offer had run out (the next person is asked). */
export async function takeOffer(tx: Tx, entryId: string): Promise<string | null> {
  return one(async () => {
    const res = await tx.execute<{ id: string | null }>(
      sql`SELECT event_waitlist_take(${entryId}::uuid) AS id`,
    );
    return res.rows[0]?.id ?? null;
  });
}

export interface DueEventReminder {
  readonly userId: string;
  readonly eventId: string;
  readonly kind: 'week' | 'day' | 'hour';
}

/**
 * Registrations with a reminder due, in system scope `event_sweep`. Each call marks what it returns
 * as sent, so a reminder is found once; when several are due at once only the most imminent comes
 * back. The rule repeats packages/core/src/events/reminders.ts (an int test compares the two).
 */
export async function dueEventReminders(tx: Tx, limit: number): Promise<DueEventReminder[]> {
  const res = await tx.execute<{ user_id: string; event_id: string; kind: string }>(
    sql`SELECT user_id, event_id, kind FROM event_due_reminders(${limit})`,
  );
  return res.rows.flatMap((r) =>
    r.kind === 'week' || r.kind === 'day' || r.kind === 'hour'
      ? [{ userId: r.user_id, eventId: r.event_id, kind: r.kind }]
      : [],
  );
}

/**
 * The sweep of overdue waitlist offers (W2's condition on T-837 part 3). Runs in system scope
 * `event_sweep` with no user. Returns how many slots it moved on: each one lost an offer nobody took
 * and was offered to the next person in its queue, or opened again when the queue was empty.
 */
export async function sweepEventOffers(tx: Tx, limit: number): Promise<number> {
  const res = await tx.execute<{ n: number }>(sql`SELECT event_sweep_offers(${limit}) AS n`);
  return res.rows[0]?.n ?? 0;
}
