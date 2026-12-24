import { AppError, aiConsentGet, aiConsentPut, aiConsentWithdraw } from '@autopilot/contracts';
import type { FastifyInstance } from 'fastify';
import type { Principal, UserTx } from '../deps';
import { defineRoute } from '../routing/defineRoute';

function need<T>(v: T | null, what: string): T {
  if (v === null) throw new AppError('internal', `${what} missing in an authenticated route`);
  return v;
}

/** Consent to AI data use (T-924). Each handler runs in the user's one RLS transaction, so a change and its audit row commit together. */
export function registerAiConsentRoutes(app: FastifyInstance): void {
  const svc = app.autopilot.aiConsent;
  const tx = (c: { tx: UserTx | null }): UserTx => need(c.tx, 'transaction');
  const uid = (c: { principal: Principal | null }): string => need(c.principal, 'principal').userId;

  defineRoute(app, aiConsentGet, { handler: (c) => svc.view(tx(c), uid(c)) });
  defineRoute(app, aiConsentPut, { handler: (c) => svc.record(tx(c), uid(c), c.body) });
  defineRoute(app, aiConsentWithdraw, {
    handler: (c) => svc.withdraw(tx(c), uid(c), c.query.client ?? 'web'),
  });
}
