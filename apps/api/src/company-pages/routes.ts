import { AppError, companyPagesCreate, companyPagesList } from '@autopilot/contracts';
import type { FastifyInstance } from 'fastify';
import type { Principal, UserTx } from '../deps';
import { defineRoute } from '../routing/defineRoute';

function need<T>(v: T | null, what: string): T {
  if (v === null) throw new AppError('internal', `${what} missing in an authenticated route`);
  return v;
}

/** Company careers pages a user adds (T-951). The API records the request; a worker checks the page. */
export function registerCompanyPagesRoutes(app: FastifyInstance): void {
  const svc = app.autopilot.companyPages;
  const tx = (c: { tx: UserTx | null }): UserTx => need(c.tx, 'transaction');
  const uid = (c: { principal: Principal | null }): string => need(c.principal, 'principal').userId;

  defineRoute(app, companyPagesList, { handler: (c) => svc.list(tx(c)) });
  defineRoute(app, companyPagesCreate, { handler: (c) => svc.create(tx(c), uid(c), c.body) });
}
