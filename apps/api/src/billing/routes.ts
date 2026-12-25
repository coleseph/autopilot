import {
  AppError,
  billingCheckout,
  billingGet,
  billingPortal,
  billingStripeWebhook,
} from '@autopilot/contracts';
import type { FastifyInstance } from 'fastify';
import type { UserTx } from '../deps';
import { defineRoute } from '../routing/defineRoute';

function need<T>(v: T | null, what: string): T {
  if (v === null) throw new AppError('internal', `${what} missing in an authenticated route`);
  return v;
}

/** Billing routes (T-508). The caller's own rows only; the view runs inside the RLS transaction. */
export function registerBillingRoutes(app: FastifyInstance): void {
  const svc = () => app.autopilot.billing;
  const tx = (c: { tx: UserTx | null }): UserTx => need(c.tx, 'transaction');
  const uid = (c: { principal: { userId: string } | null }): string =>
    need(c.principal, 'principal').userId;
  defineRoute(app, billingGet, { handler: (c) => svc().get(tx(c), uid(c)) });
  // externalIo: no transaction is open while these call Stripe.
  defineRoute(app, billingCheckout, {
    handler: (c) => {
      // Web sends no `client`; the app must say which store it is (T-933 section 5).
      const fromApp = need(c.principal, 'principal').audience === 'mobile';
      if (fromApp !== (c.body.client !== undefined))
        throw new AppError('invalid_request', 'client does not fit this caller');
      return svc().checkout(uid(c), c.body);
    },
  });
  defineRoute(app, billingPortal, {
    handler: (c) => {
      const fromApp = need(c.principal, 'principal').audience === 'mobile';
      if (fromApp !== (c.query.client !== undefined))
        throw new AppError('invalid_request', 'client does not fit this caller');
      return svc().portal(uid(c), c.query.client);
    },
  });
  defineRoute(app, billingStripeWebhook, {
    handler: async (c) => {
      await svc().receiveStripeEvent(c.rawBody, c.signature);
      return { received: true as const };
    },
  });
}
