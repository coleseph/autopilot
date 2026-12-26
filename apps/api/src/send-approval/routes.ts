import {
  AppError,
  sendApprovalGet,
  sendApprovalGrant,
  sendApprovalNarrow,
  sendApprovalWithdraw,
} from '@autopilot/contracts';
import type { FastifyInstance } from 'fastify';
import type { Principal, UserTx } from '../deps';
import { defineRoute } from '../routing/defineRoute';
import type { SendAuditClient } from './types';

function need<T>(v: T | null, what: string): T {
  if (v === null) throw new AppError('internal', `${what} missing in an authenticated route`);
  return v;
}

/** The send approval (T-955). Each handler runs in the user's one RLS transaction, so a change and its audit row commit together. */
export function registerSendApprovalRoutes(app: FastifyInstance): void {
  const svc = app.autopilot.sendApproval;
  const tx = (c: { tx: UserTx | null }): UserTx => need(c.tx, 'transaction');
  const uid = (c: { principal: Principal | null }): string => need(c.principal, 'principal').userId;
  // The extension is named from its auth audience, never from the query: a request cannot claim it,
  // and the extension cannot claim to be the web.
  const clientOf = (
    c: { principal: Principal | null },
    given: 'web' | 'ios' | 'android' | undefined,
  ): SendAuditClient => {
    const audience = need(c.principal, 'principal').audience;
    if (audience === 'extension') return 'extension';
    return given ?? (audience === 'mobile' ? 'ios' : 'web');
  };

  defineRoute(app, sendApprovalGet, { handler: (c) => svc.view(tx(c), uid(c)) });
  defineRoute(app, sendApprovalGrant, {
    handler: (c) => svc.grant(tx(c), uid(c), c.body),
  });
  defineRoute(app, sendApprovalNarrow, {
    handler: (c) => svc.narrow(tx(c), uid(c), c.body.scope, clientOf(c, c.body.client)),
  });
  defineRoute(app, sendApprovalWithdraw, {
    handler: (c) => svc.withdraw(tx(c), uid(c), clientOf(c, c.query.client)),
  });
}
