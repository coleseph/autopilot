/**
 * Billing (T-508 section 7). The view comes from the entitlements and subscriptions rows that only
 * the billing worker writes; a user with no row is on the free plan. Checkout and the portal call
 * Stripe outside any transaction and never change the plan themselves: the plan follows only from
 * the sync that Stripe's webhook then triggers.
 */
import type { StripePort } from '@autopilot/billing';
import type { PLAN_CATALOG } from '@autopilot/core';
import { AppError, type BillingProduct } from '@autopilot/contracts';
import {
  linkBillingCustomer,
  loadBillingCustomerId,
  loadEntitlements,
  loadGrantingSubscription,
  type DataAccess,
  type Tx,
} from '@autopilot/db';
import { writeAudit } from '@autopilot/observability';
import type { Logger, UserTx } from '../deps';
import type { BillingService } from './types';
import type { StripeWebhookReceiver } from './webhook';

const db = (tx: UserTx): Tx => tx as Tx;

/** Product → Stripe price lookup key. Typed against the catalog, so an unsold key cannot appear. */
const PRICE_FOR: Record<BillingProduct, keyof typeof PLAN_CATALOG.priceLookupKeys> = {
  pro_monthly: 'autopilot_pro_monthly',
};

export interface BillingCheckoutOptions {
  readonly data: Pick<DataAccess, 'withUserTx' | 'withSystemTx'>;
  readonly stripe: StripePort;
  /** WEB_ORIGIN: the only base for success, cancel and return URLs (no open redirect). */
  readonly webOrigin: string;
  readonly logger: Logger;
  readonly now?: () => Date;
}

export interface BillingServiceOptions {
  readonly webhook?: StripeWebhookReceiver;
  /** Unset until Stripe is configured: checkout and portal then answer 503. */
  readonly checkout?: BillingCheckoutOptions;
}

/** The Stripe error class and code only: messages can echo customer ids (S2). */
function stripeErrorKind(err: unknown): Record<string, string> {
  const e = err as { type?: unknown; code?: unknown; name?: unknown };
  const pick = (v: unknown) => (typeof v === 'string' ? v.slice(0, 64) : 'unknown');
  return { type: pick(e.type ?? e.name), code: pick(e.code) };
}

function checkoutFlow(o: BillingCheckoutOptions) {
  const now = () => o.now?.() ?? new Date();
  const origin = new URL(o.webOrigin).origin;
  const page = (query: string) => `${origin}/settings/billing${query}`;
  /** Any failure talking to Stripe is a 503; its message is neither returned nor logged. */
  const viaStripe = async <T>(op: string, call: () => Promise<T>): Promise<T> => {
    try {
      return await call();
    } catch (err) {
      o.logger.error(
        { event: 'billing.stripe_failed', op, ...stripeErrorKind(err) },
        'stripe call failed',
      );
      throw new AppError('unavailable', 'Billing is temporarily unavailable');
    }
  };
  const sync = <T>(userId: string, reason: string, traceId: string, fn: (tx: Tx) => Promise<T>) =>
    o.data.withSystemTx({ scope: 'billing_sync', userId, reason, traceId }, fn);

  /** The linked customer, creating it in Stripe first when the user has none. */
  async function customerFor(userId: string, traceId: string): Promise<string> {
    const linked = await sync(userId, 'read billing customer', traceId, (tx) =>
      loadBillingCustomerId(tx, userId),
    );
    if (linked !== null) return linked;
    // Stripe replays the same customer for this key (24 h), so a retry creates no second one.
    const created = await viaStripe('create_customer', () =>
      o.stripe.createCustomer(userId, `autopilot:customer:${userId}`),
    );
    return sync(userId, 'link billing customer', traceId, (tx) =>
      linkBillingCustomer(tx, userId, created),
    );
  }

  return {
    async checkout(userId: string, product: BillingProduct, traceId: string) {
      const paid = await o.data.withUserTx(userId, async (tx) => {
        const e = await loadEntitlements(tx, userId);
        const sub = await loadGrantingSubscription(tx, userId, e.stripeSubscriptionId);
        return e.planKey !== 'free' || sub !== null;
      });
      if (paid) throw new AppError('conflict', 'This account already has a paid plan');
      const customerId = await customerFor(userId, traceId);
      // A double click within the same minute returns the same session.
      const minute = Math.floor(now().getTime() / 60_000);
      const url = await viaStripe('create_checkout', () =>
        o.stripe.createCheckoutSession({
          customerId,
          userId,
          priceLookupKey: PRICE_FOR[product],
          successUrl: page('?checkout=success'),
          cancelUrl: page('?checkout=cancel'),
          idempotencyKey: `autopilot:checkout:${userId}:${String(minute)}`,
        }),
      );
      return { url };
    },

    async portal(userId: string, traceId: string) {
      const customerId = await sync(userId, 'open billing portal', traceId, async (tx) => {
        const id = await loadBillingCustomerId(tx, userId);
        if (id !== null) {
          await writeAudit(tx, {
            userId,
            actor: `user:${userId}`,
            action: 'billing.portal_opened',
            target: { type: 'user', id: userId },
          });
        }
        return id;
      });
      if (customerId === null) throw new AppError('conflict', 'This account has no subscription');
      const url = await viaStripe('create_portal', () =>
        o.stripe.createPortalSession(customerId, page('')),
      );
      return { url };
    },
  };
}

export function createBillingService(opts: BillingServiceOptions = {}): BillingService {
  const flow = opts.checkout === undefined ? null : checkoutFlow(opts.checkout);
  const configured = () => {
    if (flow === null) throw new AppError('unavailable', 'Billing is not configured');
    return flow;
  };
  return {
    async receiveStripeEvent(rawBody, signature) {
      // Fail closed: without configured secrets every event is refused (and Stripe retries).
      if (opts.webhook === undefined) throw new AppError('internal', 'Billing is not configured');
      await opts.webhook(rawBody, signature);
    },
    checkout: (userId, product, traceId) => configured().checkout(userId, product, traceId),
    portal: (userId, traceId) => configured().portal(userId, traceId),
    async get(tx, userId) {
      const t = db(tx);
      const e = await loadEntitlements(t, userId);
      const sub = await loadGrantingSubscription(t, userId, e.stripeSubscriptionId);
      return {
        plan: e.planKey,
        catalogVersion: e.catalogVersion,
        entitlements: {
          dailyCap: e.dailyCap,
          weeklyCap: e.weeklyCap,
          voiceMinutesMonth: e.voiceMinutesMonth,
          agentDraftsWeek: e.agentDraftsWeek,
        },
        subscription:
          sub === null
            ? null
            : {
                status: sub.status,
                periodEnd: sub.periodEnd === null ? null : sub.periodEnd.toISOString(),
                cancelAtPeriodEnd: sub.cancelAtPeriodEnd,
              },
      };
    },
  };
}
