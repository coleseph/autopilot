import { AppError, needsYouList, needsYouResolve } from '@autopilot/contracts';
import type { FastifyInstance } from 'fastify';
import type { Principal, UserTx } from '../deps';
import { defineRoute } from '../routing/defineRoute';
import { pageRequest, toPage } from '../routing/paging';

function need<T>(v: T | null, what: string): T {
  if (v === null) throw new AppError('internal', `${what} missing in an authenticated route`);
  return v;
}

/** Needs-you queue routes (T-410). Items are scoped by the principal; the item route proves ownership first. */
export function registerNeedsYouRoutes(app: FastifyInstance): void {
  const svc = () => app.autopilot.needsYou;
  const tx = (c: { tx: UserTx | null }): UserTx => need(c.tx, 'transaction');
  const uid = (c: { principal: Principal | null }): string => need(c.principal, 'principal').userId;

  defineRoute(app, needsYouList, {
    handler: async (c) => {
      const page = pageRequest(c.query);
      return toPage(await svc().list(tx(c), uid(c), page), page);
    },
  });
  defineRoute(app, needsYouResolve, {
    ownership: (t, principal, id) => svc().owns(t, principal.userId, id),
    handler: (c) => svc().resolve(tx(c), uid(c), c.params.itemId, c.body),
  });
}
