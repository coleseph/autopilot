import { AppError, preferencesGet, preferencesPut } from '@autopilot/contracts';
import type { FastifyInstance } from 'fastify';
import type { Principal, UserTx } from '../deps';
import { defineRoute } from '../routing/defineRoute';

function need<T>(v: T | null, what: string): T {
  if (v === null) throw new AppError('internal', `${what} missing in an authenticated route`);
  return v;
}

/** Preference routes (T-204). The profile is an owner resource: ownership is proven before the handler runs. */
export function registerPreferenceRoutes(app: FastifyInstance): void {
  const svc = app.autopilot.preferences;
  const ownership = (tx: UserTx, p: Principal, id: string) =>
    app.autopilot.profiles.owns(tx, p.userId, id);
  const tx = (c: { tx: UserTx | null }): UserTx => need(c.tx, 'transaction');
  const uid = (c: { principal: Principal | null }): string => need(c.principal, 'principal').userId;

  defineRoute(app, preferencesGet, {
    ownership,
    handler: (c) => svc.get(tx(c), uid(c), c.params.profileId),
  });
  defineRoute(app, preferencesPut, {
    ownership,
    handler: (c) => svc.put(tx(c), uid(c), c.params.profileId, c.body),
  });
}
