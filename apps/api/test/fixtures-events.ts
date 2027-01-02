import { R1 } from './helpers';
import type { RouteFixture } from './authz-matrix';

/** The event routes' fixtures (T-837), apart from fixtures.ts so that file stays under 400 lines. */
export const eventFixtures: Record<string, RouteFixture> = {
  'events.list': {},
  'events.get': { params: { eventId: R1 } },
  'events.register': { params: { eventId: R1 } },
  'events.cancel': { params: { eventId: R1 } },
  'events.calendar': { params: { eventId: R1 } },
  'events.slots': { params: { eventId: R1 } },
  'events.book': { params: { eventId: R1, slotId: R1 } },
  'events.unbook': { params: { eventId: R1, bookingId: R1 } },
  'events.waitlistJoin': { params: { eventId: R1, slotId: R1 } },
  'events.waitlistLeave': { params: { eventId: R1, entryId: R1 } },
  'events.waitlistTake': { params: { eventId: R1, entryId: R1 } },
};
