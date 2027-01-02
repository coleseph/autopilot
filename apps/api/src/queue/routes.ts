import {
  AppError,
  postingsReport,
  queueAccept,
  rolesApply,
  queueList,
  queueSave,
  queueShelf,
  queueSkip,
  queueUnskip,
} from '@autopilot/contracts';
import type { FastifyInstance } from 'fastify';
import type { Principal, UserTx } from '../deps';
import { defineRoute } from '../routing/defineRoute';

function need<T>(v: T | null, what: string): T {
  if (v === null) throw new AppError('internal', `${what} missing in an authenticated route`);
  return v;
}

export const DEFAULT_QUEUE_LIMIT = 25;

/** Ranked queue routes (T-311). Profile and match ownership are proven before the handler runs. */
export function registerQueueRoutes(app: FastifyInstance): void {
  const svc = () => app.autopilot.queue;
  const tx = (c: { tx: UserTx | null }): UserTx => need(c.tx, 'transaction');
  const uid = (c: { principal: Principal | null }): string => need(c.principal, 'principal').userId;

  defineRoute(app, queueList, {
    ownership: (t, principal, id) => svc().ownsProfile(t, principal.userId, id),
    handler: (c) =>
      svc().list(tx(c), uid(c), c.params.profileId, c.query.limit ?? DEFAULT_QUEUE_LIMIT),
  });
  defineRoute(app, queueAccept, {
    ownership: (t, principal, id) => svc().ownsMatch(t, principal.userId, id),
    handler: (c) => svc().accept(tx(c), uid(c), c.params.matchId),
  });
  defineRoute(app, rolesApply, {
    ownership: (t, principal, id) => svc().ownsProfile(t, principal.userId, id),
    handler: (c) => svc().acceptRole(tx(c), uid(c), c.params.profileId, c.params.roleId),
  });
  // CO-16: ownership means the posting is one the user has a match or an application for.
  defineRoute(app, postingsReport, {
    ownership: (t, principal, id) => svc().ownsJob(t, principal.userId, id),
    handler: async (c) => {
      const { created } = await svc().reportPosting(tx(c), uid(c), c.params.jobId, {
        reason: c.body.reason,
        note: c.body.note,
      });
      return { jobId: c.params.jobId, reported: true as const, created };
    },
  });
  defineRoute(app, queueSkip, {
    ownership: (t, principal, id) => svc().ownsMatch(t, principal.userId, id),
    handler: async (c) => {
      await svc().skip(tx(c), uid(c), c.params.matchId, c.body.reason);
      return { matchId: c.params.matchId, skipped: true as const };
    },
  });
  defineRoute(app, queueShelf, {
    ownership: (t, principal, id) => svc().ownsProfile(t, principal.userId, id),
    handler: async (c) => ({
      items: await svc().shelf(tx(c), uid(c), c.params.profileId, c.query.kind),
    }),
  });
  defineRoute(app, queueSave, {
    ownership: (t, principal, id) => svc().ownsMatch(t, principal.userId, id),
    handler: async (c) => {
      await svc().save(tx(c), uid(c), c.params.matchId, c.body.saved);
      return { matchId: c.params.matchId, saved: c.body.saved };
    },
  });
  defineRoute(app, queueUnskip, {
    ownership: (t, principal, id) => svc().ownsMatch(t, principal.userId, id),
    handler: async (c) => {
      await svc().unskip(tx(c), uid(c), c.params.matchId);
      return { matchId: c.params.matchId, restored: true as const };
    },
  });
}
