import { AppError, type EventSlotView } from '@autopilot/contracts';
import {
  auditEventAction,
  bookSlot,
  cancelBooking,
  EventBookError,
  joinWaitlist,
  leaveWaitlist,
  listEventSlots,
  takeOffer,
  type Tx,
} from '@autopilot/db';
import { currentOrigin } from '@autopilot/observability';
import type { UserTx } from '../deps';
import type { EventsService } from './types';

const db = (tx: UserTx): Tx => tx as Tx;
const STATUSES = ['open', 'mine', 'my_offer', 'waiting', 'full'] as const;

function status(v: string): EventSlotView['status'] {
  const found = STATUSES.find((s) => s === v);
  if (found === undefined)
    throw new AppError('internal', 'a slot holds a status the contract does not know');
  return found;
}

/** A refused booking, as an error with the fixed code as its message (the screen words it). */
function refused(e: EventBookError): AppError {
  if (e.refusal === 'no_such_slot') return new AppError('not_found', 'No such slot');
  if (e.refusal === 'not_registered') return new AppError('forbidden', e.refusal);
  return new AppError('conflict', e.refusal);
}

async function guarded<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (e) {
    if (e instanceof EventBookError) throw refused(e);
    throw e;
  }
}

const trace = (): string => currentOrigin().traceId;

/** Booking and the waitlist for a candidate (T-837 part 3b): the database decides; this audits by id. */
export function createBookings(): Pick<
  EventsService,
  'slots' | 'book' | 'unbook' | 'waitlistJoin' | 'waitlistLeave' | 'waitlistTake'
> {
  return {
    async slots(tx, eventId) {
      return (await listEventSlots(db(tx), eventId)).map((s) => ({
        slotId: s.slotId,
        startsAt: s.startsAt.toISOString(),
        employer: s.employer,
        status: status(s.status),
        bookingId: s.bookingId,
        entryId: s.entryId,
      }));
    },

    async book(tx, userId, slotId) {
      const id = await guarded(() => bookSlot(db(tx), slotId));
      await auditEventAction(db(tx), userId, 'event.booked', id, trace());
      return id;
    },

    async unbook(tx, userId, bookingId) {
      if (await cancelBooking(db(tx), bookingId))
        await auditEventAction(db(tx), userId, 'event.booking_cancelled', bookingId, trace());
    },

    async waitlistJoin(tx, userId, slotId) {
      const id = await guarded(() => joinWaitlist(db(tx), slotId));
      await auditEventAction(db(tx), userId, 'event.waitlist_joined', id, trace());
      return id;
    },

    async waitlistLeave(tx, userId, entryId) {
      if (await leaveWaitlist(db(tx), entryId))
        await auditEventAction(db(tx), userId, 'event.waitlist_left', entryId, trace());
    },

    async waitlistTake(tx, userId, entryId) {
      const id = await guarded(() => takeOffer(db(tx), entryId));
      if (id !== null) await auditEventAction(db(tx), userId, 'event.offer_taken', id, trace());
      return id;
    },
  };
}
