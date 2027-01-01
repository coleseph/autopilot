import {
  AppError,
  currentEmployerGet,
  currentEmployerPatch,
  currentEmployerPut,
} from '@autopilot/contracts';
import type { FastifyInstance } from 'fastify';
import type { Principal, UserTx } from '../deps';
import { defineRoute } from '../routing/defineRoute';

function need<T>(v: T | null, what: string): T {
  if (v === null) throw new AppError('internal', `${what} missing in an authenticated route`);
  return v;
}

/** The current-employer answers (T-998). Each handler runs in the user's one RLS transaction. */
export function registerCurrentEmployerRoutes(app: FastifyInstance): void {
  const svc = app.autopilot.currentEmployer;
  const tx = (c: { tx: UserTx | null }): UserTx => need(c.tx, 'transaction');
  const uid = (c: { principal: Principal | null }): string => need(c.principal, 'principal').userId;

  defineRoute(app, currentEmployerGet, { handler: (c) => svc.view(tx(c), uid(c)) });
  defineRoute(app, currentEmployerPatch, {
    handler: (c) => svc.save(tx(c), uid(c), c.body, false),
  });
  defineRoute(app, currentEmployerPut, {
    handler: (c) => svc.save(tx(c), uid(c), c.body, true),
  });
}
