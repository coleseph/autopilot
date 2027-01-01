import {
  AppError,
  savedSearchesCreate,
  savedSearchesDelete,
  savedSearchesList,
  savedSearchesPatch,
} from '@autopilot/contracts';
import type { FastifyInstance } from 'fastify';
import type { Principal, UserTx } from '../deps';
import { defineRoute } from '../routing/defineRoute';

function need<T>(v: T | null, what: string): T {
  if (v === null) throw new AppError('internal', `${what} missing in an authenticated route`);
  return v;
}

/** Saved searches (T-963). Each handler runs in the user's one RLS transaction. */
export function registerSavedSearchRoutes(app: FastifyInstance): void {
  const svc = app.autopilot.savedSearches;
  const tx = (c: { tx: UserTx | null }): UserTx => need(c.tx, 'transaction');
  const uid = (c: { principal: Principal | null }): string => need(c.principal, 'principal').userId;

  defineRoute(app, savedSearchesList, { handler: (c) => svc.list(tx(c), uid(c)) });
  defineRoute(app, savedSearchesCreate, {
    handler: (c) => svc.create(tx(c), uid(c), c.body),
  });
  defineRoute(app, savedSearchesPatch, {
    handler: (c) => svc.patch(tx(c), uid(c), c.params.id, c.body),
  });
  defineRoute(app, savedSearchesDelete, {
    handler: (c) => svc.remove(tx(c), uid(c), c.params.id),
  });
}
