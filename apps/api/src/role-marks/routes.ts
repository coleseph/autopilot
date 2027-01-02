import { AppError, rolesHide, rolesMarked, rolesSave } from '@autopilot/contracts';
import type { FastifyInstance } from 'fastify';
import type { Principal, UserTx } from '../deps';
import { defineRoute } from '../routing/defineRoute';

function need<T>(v: T | null, what: string): T {
  if (v === null) throw new AppError('internal', `${what} missing in an authenticated route`);
  return v;
}

/** Save, hide and list a person's job roles (T-962). Each handler runs in the user's one RLS transaction. */
export function registerRoleMarkRoutes(app: FastifyInstance): void {
  const svc = app.autopilot.roleMarks;
  const tx = (c: { tx: UserTx | null }): UserTx => need(c.tx, 'transaction');
  const uid = (c: { principal: Principal | null }): string => need(c.principal, 'principal').userId;

  defineRoute(app, rolesSave, {
    handler: (c) => svc.set(tx(c), uid(c), c.params.roleId, 'saved', c.body.on),
  });
  defineRoute(app, rolesHide, {
    handler: (c) => svc.set(tx(c), uid(c), c.params.roleId, 'hidden', c.body.on),
  });
  defineRoute(app, rolesMarked, {
    handler: (c) => svc.marked(tx(c), uid(c), c.params.kind),
  });
}
