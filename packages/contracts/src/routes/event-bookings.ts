import { z } from 'zod';
import { Id, strict } from '../common';
import { defineContract, type AuthPolicy } from '../route';
import { eventsCalendar, eventsCancel, eventsGet, eventsList, eventsRegister } from './events';

/**
 * Booking a slot at an event and the waitlist (T-837 part 3b, docs/design/T-835.md 4.2 and 10). A
 * person sees only what a slot means for them: free, theirs, offered to them, waiting, or full. A
 * refusal is one of the fixed codes below; the screen words each one.
 */
const AUTH_WEB: AuthPolicy = { kind: 'authenticated', audiences: ['web'] };

export const SLOT_STATUSES = ['open', 'mine', 'my_offer', 'waiting', 'full'] as const;

export const EventSlotView = z.object({
  slotId: Id,
  startsAt: z.iso.datetime(),
  employer: z.string(),
  status: z.enum(SLOT_STATUSES),
  bookingId: Id.nullable(),
  entryId: Id.nullable(),
});
export type EventSlotView = z.infer<typeof EventSlotView>;

/** Why a booking or a place in the queue was refused (the response's `message`). */
export const EventBookRefusal = z.enum([
  'not_registered',
  'slot_taken',
  'slot_open',
  'not_open',
  'closed',
  'person_cap',
  'employer_cap',
  'overlap',
  'no_offer',
]);
export type EventBookRefusal = z.infer<typeof EventBookRefusal>;

export const eventsSlots = defineContract({
  id: 'events.slots',
  method: 'GET',
  path: '/v1/events/:eventId/slots',
  params: strict({ eventId: Id }),
  response: z.object({ slots: z.array(EventSlotView) }),
  auth: AUTH_WEB,
});

export const eventsBook = defineContract({
  id: 'events.book',
  method: 'POST',
  path: '/v1/events/:eventId/slots/:slotId/booking',
  params: strict({ eventId: Id, slotId: Id }),
  response: z.object({ bookingId: Id }),
  auth: AUTH_WEB,
});

export const eventsUnbook = defineContract({
  id: 'events.unbook',
  method: 'DELETE',
  path: '/v1/events/:eventId/bookings/:bookingId',
  params: strict({ eventId: Id, bookingId: Id }),
  response: z.object({ ok: z.literal(true) }),
  auth: AUTH_WEB,
});

export const eventsWaitlistJoin = defineContract({
  id: 'events.waitlistJoin',
  method: 'POST',
  path: '/v1/events/:eventId/slots/:slotId/waitlist',
  params: strict({ eventId: Id, slotId: Id }),
  response: z.object({ entryId: Id }),
  auth: AUTH_WEB,
});

export const eventsWaitlistLeave = defineContract({
  id: 'events.waitlistLeave',
  method: 'DELETE',
  path: '/v1/events/:eventId/waitlist/:entryId',
  params: strict({ eventId: Id, entryId: Id }),
  response: z.object({ ok: z.literal(true) }),
  auth: AUTH_WEB,
});

/** `bookingId` is null when the offer had run out: the next person was asked. */
export const eventsWaitlistTake = defineContract({
  id: 'events.waitlistTake',
  method: 'POST',
  path: '/v1/events/:eventId/waitlist/:entryId/take',
  params: strict({ eventId: Id, entryId: Id }),
  response: z.object({ bookingId: Id.nullable() }),
  auth: AUTH_WEB,
});

/** Every event route (listing, registering, booking and the waitlist), for the route table. */
export const eventBookingRoutes = {
  'events.list': eventsList,
  'events.get': eventsGet,
  'events.register': eventsRegister,
  'events.cancel': eventsCancel,
  'events.calendar': eventsCalendar,
  'events.slots': eventsSlots,
  'events.book': eventsBook,
  'events.unbook': eventsUnbook,
  'events.waitlistJoin': eventsWaitlistJoin,
  'events.waitlistLeave': eventsWaitlistLeave,
  'events.waitlistTake': eventsWaitlistTake,
} as const;
