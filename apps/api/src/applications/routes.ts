import { AppError, applicationsSnapshot } from '@autopilot/contracts';
import type { FastifyInstance } from 'fastify';
import type { Principal, UserTx } from '../deps';
import { defineRoute } from '../routing/defineRoute';

function need<T>(v: T | null, what: string): T {
  if (v === null) throw new AppError('internal', `${what} missing in an authenticated route`);
  return v;
}

/** Application snapshot routes (T-411). Ownership is checked by the route layer before the handler runs. */
export function registerApplicationRoutes(app: FastifyInstance): void {
  const svc = app.autopilot.applications;
  defineRoute(app, applicationsSnapshot, {
    ownership: (t: UserTx, p: Principal, id: string) => svc.ownsApplication(t, p.userId, id),
    handler: (c) =>
      svc.snapshot(
        need(c.tx, 'transaction'),
        need(c.principal, 'principal').userId,
        c.params.applicationId,
      ),
  });
}
