import { z } from 'zod';
import { Id } from '../common';
import { defineContract, type AuthPolicy } from '../route';
import { strict } from '../common';

/**
 * Events a candidate can find, register for and cancel (T-837 part 2, docs/design/T-835.md 4.1 and 10).
 * Registering shares nothing with the host. Times are instants: the screen shows them in the person's
 * own zone. An event the person may not read is `not_found`, the same as one that does not exist.
 */
const AUTH_WEB: AuthPolicy = { kind: 'authenticated', audiences: ['web'] };

export const EVENT_KINDS_VIEW = [
  'fair',
  'info_session',
  'panel',
  'coffee_chats',
  'meetup',
] as const;

export const EventView = z.object({
  id: Id,
  kind: z.enum(EVENT_KINDS_VIEW),
  place: z.enum(['online', 'in_person', 'both']),
  access: z.enum(['open', 'school_email', 'invitation']),
  title: z.string(),
  text: z.string(),
  address: z.string().nullable(),
  /** IANA zone of the event; for an in-person event the screen shows this zone as well. */
  timeZone: z.string(),
  /** The person's own zone from their settings, or null (shown as UTC). */
  viewerTimeZone: z.string().nullable(),
  startsAt: z.iso.datetime(),
  endsAt: z.iso.datetime(),
  capacity: z.int(),
  /** Whether the event is over: a registration is no longer possible. */
  ended: z.boolean(),
  registration: z
    .object({ id: Id, state: z.enum(['registered', 'waitlisted', 'cancelled']) })
    .nullable(),
});
export type EventView = z.infer<typeof EventView>;

export const eventsList = defineContract({
  id: 'events.list',
  method: 'GET',
  path: '/v1/events',
  response: z.object({ events: z.array(EventView) }),
  auth: AUTH_WEB,
});

export const eventsGet = defineContract({
  id: 'events.get',
  method: 'GET',
  path: '/v1/events/:eventId',
  params: strict({ eventId: Id }),
  response: EventView,
  auth: AUTH_WEB,
});

/** Why a registration was refused. Fixed codes; the screen words them. */
export const EventRegisterRefusal = z.enum(['needs_access', 'event_over', 'event_full']);

export const eventsRegister = defineContract({
  id: 'events.register',
  method: 'POST',
  path: '/v1/events/:eventId/registration',
  params: strict({ eventId: Id }),
  response: EventView,
  auth: AUTH_WEB,
});

export const eventsCancel = defineContract({
  id: 'events.cancel',
  method: 'DELETE',
  path: '/v1/events/:eventId/registration',
  params: strict({ eventId: Id }),
  response: z.object({ ok: z.literal(true) }),
  auth: AUTH_WEB,
});

/** The calendar file and an add-to-calendar link, for a registered person. */
export const eventsCalendar = defineContract({
  id: 'events.calendar',
  method: 'GET',
  path: '/v1/events/:eventId/calendar',
  params: strict({ eventId: Id }),
  response: z.object({ filename: z.string(), ics: z.string(), googleUrl: z.string() }),
  auth: AUTH_WEB,
});
