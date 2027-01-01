import { AppError, sponsorshipGet, sponsorshipReport } from '@autopilot/contracts';
import type { FastifyInstance } from 'fastify';
import type { Principal, UserTx } from '../deps';
import { defineRoute } from '../routing/defineRoute';

function need<T>(v: T | null, what: string): T {
  if (v === null) throw new AppError('internal', `${what} missing in an authenticated route`);
  return v;
}

/** Honest signals for people who need sponsorship (T-855): public history, and a report of a wrong match. */
export function registerSponsorshipRoutes(app: FastifyInstance): void {
  const svc = app.autopilot.sponsorship;
  const tx = (c: { tx: UserTx | null }): UserTx => need(c.tx, 'transaction');
  const uid = (c: { principal: Principal | null }): string => need(c.principal, 'principal').userId;

  defineRoute(app, sponsorshipGet, { handler: (c) => svc.get(tx(c), c.query.company) });
  defineRoute(app, sponsorshipReport, {
    handler: (c) => svc.report(tx(c), uid(c), c.body),
  });
}
