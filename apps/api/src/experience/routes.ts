import { AppError, experienceImportsCreate, experienceImportsGet } from '@autopilot/contracts';
import type { FastifyInstance } from 'fastify';
import type { Principal, UserTx } from '../deps';
import { defineRoute } from '../routing/defineRoute';

function need<T>(v: T | null, what: string): T {
  if (v === null) throw new AppError('internal', `${what} missing in an authenticated route`);
  return v;
}

/** Experience routes (T-203). Every read and write runs in the request's RLS transaction. */
export function registerExperienceRoutes(app: FastifyInstance): void {
  const svc = app.autopilot.experience;
  const tx = (c: { tx: UserTx | null }): UserTx => need(c.tx, 'transaction');
  const uid = (c: { principal: Principal | null }): string => need(c.principal, 'principal').userId;

  defineRoute(app, experienceImportsCreate, {
    handler: (c) => svc.createImport(tx(c), uid(c), c.body.fileId),
  });
  defineRoute(app, experienceImportsGet, {
    ownership: (t, p, id) => svc.ownsImport(t, p.userId, id),
    handler: (c) => svc.getImport(tx(c), uid(c), c.params.importId),
  });
}
