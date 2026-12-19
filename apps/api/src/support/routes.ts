import {
  AppError,
  supportActivity,
  supportGrantsCreate,
  supportGrantsList,
  supportGrantsRevoke,
} from '@autopilot/contracts';
import type { FastifyInstance } from 'fastify';
import type { Principal, UserTx } from '../deps';
import { defineRoute } from '../routing/defineRoute';
import { pageRequest, toPage } from '../routing/paging';

function need<T>(v: T | null, what: string): T {
  if (v === null) throw new AppError('internal', `${what} missing in an authenticated route`);
  return v;
}

/** User-side support access routes (docs/design/T-512.md section 3.2). Staff reads live in apps/admin. */
export function registerSupportRoutes(app: FastifyInstance): void {
  const svc = app.autopilot.support;
  const tx = (c: { tx: UserTx | null }): UserTx => need(c.tx, 'transaction');
  const uid = (c: { principal: Principal | null }): string => need(c.principal, 'principal').userId;
  const ctx = (c: { principal: Principal | null; traceId: string }) => ({
    userId: uid(c),
    traceId: c.traceId,
  });

  defineRoute(app, supportGrantsCreate, {
    handler: (c) => svc.create(tx(c), ctx(c), c.body, new Date()),
  });
  defineRoute(app, supportGrantsList, {
    handler: async (c) => {
      const page = pageRequest(c.query);
      return toPage(await svc.list(tx(c), uid(c), new Date(), page), page);
    },
  });
  defineRoute(app, supportGrantsRevoke, {
    ownership: (t, p, id) => svc.owns(t, p.userId, id),
    handler: (c) => svc.revoke(tx(c), ctx(c), c.params.grantId, new Date()),
  });
  defineRoute(app, supportActivity, {
    handler: (c) => svc.activity(tx(c), uid(c), c.query),
  });
}
