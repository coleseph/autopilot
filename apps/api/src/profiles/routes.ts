import {
  AppError,
  profilesArchive,
  profilesCreate,
  profilesOverridesDelete,
  profilesDuplicate,
  profilesGet,
  profilesList,
  profilesMakeDefault,
  profilesOverridesPut,
  profilesTitlesPut,
  profilesResolved,
  profilesUpdate,
  type RouteContract,
} from '@autopilot/contracts';
import type { FastifyInstance } from 'fastify';
import type { RouteImpl } from '../routing/defineRoute';
import { defineRoute } from '../routing/defineRoute';
import { requireStepUp } from '../routing/authz';
import { sessionRef } from '../auth/session-ref';
import type { Principal, UserTx } from '../deps';
import type { ProfileCtx } from './types';

function need<T>(v: T | null, what: string): T {
  if (v === null) throw new AppError('internal', `${what} missing in an authenticated route`);
  return v;
}

const ctxOf = (c: { principal: Principal | null; traceId: string }): ProfileCtx => {
  const principal = need(c.principal, 'principal');
  const ref = sessionRef(principal);
  return {
    userId: principal.userId,
    traceId: c.traceId,
    // CO-22 audit session: the web session, or `pair:<id>` for a phone (T-906).
    ...(ref !== null ? { sessionId: ref } : {}),
  };
};

/** Profile routes (docs/design/T-202.md section 9). All data access goes through deps.profiles inside the request's RLS transaction. */
export function registerProfileRoutes(app: FastifyInstance): void {
  const svc = app.autopilot.profiles;
  const ownership = (tx: UserTx, p: Principal, id: string) => svc.owns(tx, p.userId, id);
  const owned = <C extends RouteContract>(handler: RouteImpl<C>['handler']): RouteImpl<C> => ({
    ownership,
    handler,
  });
  const tx = (c: { tx: UserTx | null }): UserTx => need(c.tx, 'transaction');
  const uid = (c: { principal: Principal | null }): string => need(c.principal, 'principal').userId;

  defineRoute(app, profilesList, {
    handler: async (c) => ({
      items: await svc.list(tx(c), uid(c), c.query.includeArchived === 'true'),
    }),
  });
  defineRoute(app, profilesCreate, {
    handler: (c) => svc.create(tx(c), ctxOf(c), c.body),
  });
  defineRoute(
    app,
    profilesGet,
    owned((c) => svc.get(tx(c), uid(c), c.params.profileId)),
  );
  defineRoute(
    app,
    profilesUpdate,
    owned((c) => {
      // Enabling Auto needs a recent strong authentication (ADR-0003); the contract cannot express a body-dependent step-up.
      if (c.body.autonomy === 'auto')
        requireStepUp(need(c.principal, 'principal'), Math.floor(Date.now() / 1000));
      return svc.update(tx(c), ctxOf(c), c.params.profileId, c.body);
    }),
  );
  defineRoute(
    app,
    profilesDuplicate,
    owned((c) => svc.duplicate(tx(c), ctxOf(c), c.params.profileId)),
  );
  defineRoute(
    app,
    profilesArchive,
    owned((c) => svc.archive(tx(c), ctxOf(c), c.params.profileId)),
  );
  defineRoute(
    app,
    profilesMakeDefault,
    owned((c) => svc.makeDefault(tx(c), ctxOf(c), c.params.profileId)),
  );
  defineRoute(
    app,
    profilesTitlesPut,
    owned((c) => svc.putTitles(tx(c), ctxOf(c), c.params.profileId, c.body.titles)),
  );
  defineRoute(
    app,
    profilesOverridesPut,
    owned((c) =>
      svc.putOverride(tx(c), ctxOf(c), c.params.profileId, c.params.intentKey, c.body.value),
    ),
  );
  defineRoute(
    app,
    profilesOverridesDelete,
    owned((c) => svc.deleteOverride(tx(c), ctxOf(c), c.params.profileId, c.params.intentKey)),
  );
  defineRoute(
    app,
    profilesResolved,
    owned((c) => svc.resolved(tx(c), uid(c), c.params.profileId, new Date())),
  );
}
