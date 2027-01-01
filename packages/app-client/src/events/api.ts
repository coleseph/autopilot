/**
 * Calls for events (T-837 part 2). Every call goes through the API, which decides what the person
 * may read and whether a registration is allowed. A failure is a closed reason, never API text.
 */
import {
  callRoute,
  eventsCalendar,
  eventsCancel,
  eventsGet,
  eventsList,
  eventsRegister,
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
