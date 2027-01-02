import {
  AppError,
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
} from '@autopilot/contracts';
import type { FastifyInstance } from 'fastify';
import type { Principal, UserTx } from '../deps';
import { defineRoute } from '../routing/defineRoute';

function need<T>(v: T | null, what: string): T {
  if (v === null) throw new AppError('internal', `${what} missing in an authenticated route`);
  return v;
}

/** Event routes for a candidate (T-837 part 2). The database decides what the person may read. */
export function registerEventsRoutes(app: FastifyInstance): void {
  const svc = () => app.autopilot.events;
  const tx = (c: { tx: UserTx | null }): UserTx => need(c.tx, 'transaction');
  const uid = (c: { principal: Principal | null }): string => need(c.principal, 'principal').userId;

  defineRoute(app, eventsList, {
    handler: async (c) => ({ events: [...(await svc().list(tx(c), uid(c)))] }),
  });
  defineRoute(app, eventsGet, { handler: (c) => svc().get(tx(c), uid(c), c.params.eventId) });
  defineRoute(app, eventsRegister, {
    handler: (c) => svc().register(tx(c), uid(c), c.params.eventId),
  });
  defineRoute(app, eventsCancel, {
    handler: async (c) => {
      await svc().cancel(tx(c), uid(c), c.params.eventId);
      return { ok: true as const };
    },
  });
  defineRoute(app, eventsCalendar, { handler: (c) => svc().calendar(tx(c), c.params.eventId) });
  defineRoute(app, eventsSlots, {
    handler: async (c) => ({ slots: [...(await svc().slots(tx(c), c.params.eventId))] }),
  });
  defineRoute(app, eventsBook, {
    handler: async (c) => ({ bookingId: await svc().book(tx(c), uid(c), c.params.slotId) }),
  });
  defineRoute(app, eventsUnbook, {
    handler: async (c) => {
      await svc().unbook(tx(c), uid(c), c.params.bookingId);
      return { ok: true as const };
    },
  });
  defineRoute(app, eventsWaitlistJoin, {
    handler: async (c) => ({ entryId: await svc().waitlistJoin(tx(c), uid(c), c.params.slotId) }),
  });
  defineRoute(app, eventsWaitlistLeave, {
    handler: async (c) => {
      await svc().waitlistLeave(tx(c), uid(c), c.params.entryId);
      return { ok: true as const };
    },
  });
  defineRoute(app, eventsWaitlistTake, {
    handler: async (c) => ({
      bookingId: await svc().waitlistTake(tx(c), uid(c), c.params.entryId),
    }),
  });
}
