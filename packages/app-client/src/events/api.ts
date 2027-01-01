/**
 * Calls for events (T-837 part 2). Every call goes through the API, which decides what the person
 * may read and whether a registration is allowed. A failure is a closed reason, never API text.
 */
import {
  callRoute,
  eventsBook,
  eventsCalendar,
  eventsCancel,
  eventsGet,
  eventsList,
  eventsRegister,
  eventsSlots,
  eventsUnbook,
  eventsWaitlistJoin,
  eventsWaitlistLeave,
  eventsWaitlistTake,
  type EventSlotView,
  type EventView,
} from '@autopilot/contracts';
import type { Call } from '../call.js';
import type { Outcome } from '../outcome.js';

export function loadEvents(call: Call): Promise<Outcome<readonly EventView[]>> {
  return call(async (opts) => (await callRoute(eventsList, undefined, opts)).events);
}

export function loadEvent(call: Call, eventId: string): Promise<Outcome<EventView>> {
  return call((opts) => callRoute(eventsGet, { params: { eventId } }, opts));
}

export function registerForEvent(call: Call, eventId: string): Promise<Outcome<EventView>> {
  return call((opts) => callRoute(eventsRegister, { params: { eventId } }, opts));
}

export function cancelEventRegistration(call: Call, eventId: string): Promise<Outcome<true>> {
  return call(async (opts) => {
    await callRoute(eventsCancel, { params: { eventId } }, opts);
    return true as const;
  });
}

export function loadEventCalendar(
  call: Call,
  eventId: string,
): Promise<Outcome<{ filename: string; ics: string; googleUrl: string }>> {
  return call((opts) => callRoute(eventsCalendar, { params: { eventId } }, opts));
}

export function loadEventSlots(
  call: Call,
  eventId: string,
): Promise<Outcome<readonly EventSlotView[]>> {
  return call(async (opts) => (await callRoute(eventsSlots, { params: { eventId } }, opts)).slots);
}

/** The five things a person does with a slot (T-837 part 3b). */
export type SlotIntent = 'book' | 'unbook' | 'join' | 'leave' | 'take';

/** `id` is the slot for book and join, the booking for unbook, and the queue entry for leave and take. The boolean is false only when a taken offer had run out. */
export function changeSlot(
  call: Call,
  eventId: string,
  intent: SlotIntent,
  id: string,
): Promise<Outcome<boolean>> {
  return call(async (opts) => {
    switch (intent) {
      case 'book':
        await callRoute(eventsBook, { params: { eventId, slotId: id } }, opts);
        break;
      case 'unbook':
        await callRoute(eventsUnbook, { params: { eventId, bookingId: id } }, opts);
        break;
      case 'join':
        await callRoute(eventsWaitlistJoin, { params: { eventId, slotId: id } }, opts);
        break;
      case 'leave':
        await callRoute(eventsWaitlistLeave, { params: { eventId, entryId: id } }, opts);
        break;
      case 'take': {
        const { bookingId } = await callRoute(
          eventsWaitlistTake,
          { params: { eventId, entryId: id } },
          opts,
        );
        // false: the offer had run out and the next person was asked.
        return bookingId !== null;
      }
    }
    return true;
  });
}
