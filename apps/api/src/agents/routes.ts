import {
  AppError,
  agentsActionApprove,
  agentsActionExecute,
  agentsActionReject,
  agentsActionsList,
} from '@autopilot/contracts';
import type { FastifyInstance } from 'fastify';
import { sessionRef } from '../auth/session-ref';
import type { Principal, UserTx } from '../deps';
import { denied } from './service';
import { defineRoute } from '../routing/defineRoute';
import { pageRequest, toPage } from '../routing/paging';

function need<T>(v: T | null, what: string): T {
  if (v === null) throw new AppError('internal', `${what} missing in an authenticated route`);
  return v;
}

/** Agent action routes (T-604 9c). Id routes prove ownership first; none of them sends anything. */
/**
 * What the "first approval in a session needs a fresh sign-in" rule counts against: the web session,
 * or a phone's pairing as `pair:<id>` (sessionRef). The extension never approves. Null fails closed.
 */
export function approvalSessionKey(p: Principal): string | null {
  if (p.audience === 'web') return p.sid ?? null;
  if (p.audience === 'mobile') return p.pairingId === undefined ? null : sessionRef(p);
  return null;
}

export function registerAgentRoutes(app: FastifyInstance): void {
  const svc = () => app.autopilot.agents;
  const uid = (c: { principal: Principal | null }): string => need(c.principal, 'principal').userId;
  const ownership = (t: UserTx, principal: Principal, id: string) =>
    svc().owns(t, principal.userId, id);

  defineRoute(app, agentsActionsList, {
    handler: async (c) => {
      const page = pageRequest(c.query);
      return toPage(await svc().list(need(c.tx, 'transaction'), uid(c), page), page);
    },
  });
  defineRoute(app, agentsActionApprove, {
    ownership,
    handler: async (c) => {
      const p = need(c.principal, 'principal');
      // The step-up is per session: with nothing to bind it to, fail closed. A phone binds to its
      // pairing (T-906), and its authTime is set only while it holds a valid step-up grant.
      const bound = approvalSessionKey(p);
      if (bound === null) throw denied('step_up_required');
      // Without a known last sign-in the session counts as stale, so the first approval needs step-up.
      const authTime = new Date((p.authTime ?? 0) * 1000);
      await svc().approve(p.userId, { id: bound, authTime }, c.params.actionId);
      return { id: c.params.actionId, status: 'approved' as const };
    },
  });
  defineRoute(app, agentsActionReject, {
    ownership,
    handler: async (c) => {
      await svc().reject(uid(c), c.params.actionId);
      return { id: c.params.actionId, status: 'rejected' as const };
    },
  });
  defineRoute(app, agentsActionExecute, {
    ownership,
    handler: async (c) => ({
      id: c.params.actionId,
      handoff: await svc().execute(uid(c), c.params.actionId),
    }),
  });
}
