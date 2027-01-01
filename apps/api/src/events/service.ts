import { calendarFile, googleCalendarLink } from '@autopilot/core';
import { AppError, type EventView } from '@autopilot/contracts';
import {
  auditEventAction,
  cancelEventRegistration,
  EventRegisterError,
  getEventForCandidate,
  listEventsForCandidate,
  registerForEvent,
  userTimeZone,
  type EventSummary,
  type Tx,
} from '@autopilot/db';
import { currentOrigin } from '@autopilot/observability';
import type { UserTx } from '../deps';
import { createBookings } from './bookings';
import type { EventsService } from './types';

const db = (tx: UserTx): Tx => tx as Tx;

const KINDS = ['fair', 'info_session', 'panel', 'coffee_chats', 'meetup'] as const;
const PLACES = ['online', 'in_person', 'both'] as const;
const ACCESS = ['open', 'school_email', 'invitation'] as const;
const STATES = ['registered', 'waitlisted', 'cancelled'] as const;

function pick<T extends string>(all: readonly T[], v: string): T {
  const found = all.find((x) => x === v);
  if (found === undefined)
    throw new AppError('internal', 'an event row holds a value the contract does not know');
  return found;
}

function view(e: EventSummary, now: Date, viewerTimeZone: string | null): EventView {
  return {
    id: e.id,
    kind: pick(KINDS, e.kind),
    place: pick(PLACES, e.place),
    access: pick(ACCESS, e.access),
    title: e.title,
    text: e.text,
    address: e.address,
    timeZone: e.timeZone,
    viewerTimeZone,
    startsAt: e.startsAt.toISOString(),
    endsAt: e.endsAt.toISOString(),
    capacity: e.capacity,
    ended: e.endsAt.getTime() <= now.getTime(),
    registration:
      e.registration === null
        ? null
        : { id: e.registration.id, state: pick(STATES, e.registration.state) },
  };
}

async function need(tx: UserTx, eventId: string): Promise<EventSummary> {
  const e = await getEventForCandidate(db(tx), eventId);
  if (e === null) throw new AppError('not_found', 'No such event');
  return e;
}

/** A refused registration, as an error with a fixed code (the screen words it). */
function refused(r: EventRegisterError): AppError {
  if (r.refusal === 'not_found') return new AppError('not_found', 'No such event');
  if (r.refusal === 'needs_access') return new AppError('forbidden', 'needs_access');
  return new AppError('conflict', r.refusal);
}

export function createEventsService(now: () => Date = () => new Date()): EventsService {
  return {
    ...createBookings(),
    async list(tx, userId) {
      const zone = await userTimeZone(db(tx), userId);
      return (await listEventsForCandidate(db(tx))).map((e) => view(e, now(), zone));
    },

    async get(tx, userId, eventId) {
      return view(await need(tx, eventId), now(), await userTimeZone(db(tx), userId));
    },

    async register(tx, userId, eventId) {
      // An event the person may not read is not found, the same as for a read.
      await need(tx, eventId);
      try {
        const id = await registerForEvent(db(tx), eventId);
        await auditEventAction(db(tx), userId, 'event.registered', id, currentOrigin().traceId);
      } catch (e) {
        if (e instanceof EventRegisterError) throw refused(e);
        throw e;
      }
      return view(await need(tx, eventId), now(), await userTimeZone(db(tx), userId));
    },

    async cancel(tx, userId, eventId) {
      const changed = await cancelEventRegistration(db(tx), eventId);
      if (changed)
        await auditEventAction(db(tx), userId, 'event.cancelled', eventId, currentOrigin().traceId);
    },

    async calendar(tx, eventId) {
      const e = await need(tx, eventId);
      if (e.registration?.state !== 'registered')
        throw new AppError('not_found', 'Register to add this to a calendar');
      const ev = {
        registrationId: e.registration.id,
        sequence: e.revision,
        title: e.title,
        startsAt: e.startsAt,
        endsAt: e.endsAt,
        location: e.place === 'online' ? undefined : (e.address ?? undefined),
        description: e.text.slice(0, 500),
        now: now(),
      };
      return { filename: 'event.ics', ics: calendarFile(ev), googleUrl: googleCalendarLink(ev) };
    },
  };
}
