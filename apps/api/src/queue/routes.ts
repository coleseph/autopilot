import { AppError, queueAccept, queueList, queueSkip } from '@autopilot/contracts';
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
  defineRoute(app, queueSkip, {
    ownership: (t, principal, id) => svc().ownsMatch(t, principal.userId, id),
    handler: async (c) => {
      await svc().skip(tx(c), uid(c), c.params.matchId, c.body.reason);
      return { matchId: c.params.matchId, skipped: true as const };
    },
  });
}
