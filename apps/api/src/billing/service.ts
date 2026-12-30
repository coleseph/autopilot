/**
 * Billing (T-508 section 7). The view comes from the entitlements and subscriptions rows that only
 * the billing worker writes; a user with no row is on the free plan. Checkout and the portal call
 * Stripe outside any transaction and never change the plan themselves: the plan follows only from
 * the sync that Stripe's webhook then triggers.
 */
import type { StripePort } from '@autopilot/billing';
import type { PLAN_CATALOG } from '@autopilot/core';
import { AppError, type BillingProduct, type CheckoutInput } from '@autopilot/contracts';
import {
  anySwitchOn,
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

import { currentOrigin } from '@autopilot/observability';
const db = (tx: UserTx): Tx => tx as Tx;

/** The kill switch that hides each app's purchase links (T-933 section 4). */
const SWITCH_FOR = {
  ios: 'billing.links.off.ios',
  android: 'billing.links.off.android',
} as const;

/** Product → Stripe price lookup key. Typed against the catalog, so an unsold key cannot appear. */
const PRICE_FOR: Record<BillingProduct, keyof typeof PLAN_CATALOG.priceLookupKeys> = {
  pro_monthly: 'autopilot_pro_monthly',
};

export interface BillingCheckoutOptions {
  readonly data: Pick<DataAccess, 'withUserTx' | 'withSystemTx'>;
  readonly stripe: StripePort;
  /** WEB_ORIGIN: the only base for success, cancel and return URLs (no open redirect). */
  readonly webOrigin: string;
  /** STRIPE_PORTAL_CONFIG_MOBILE: the portal configuration the app opens. Unset: the app's portal is unavailable. */
  readonly portalConfigMobile?: string;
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
  const sync = <T>(userId: string, reason: string, fn: (tx: Tx) => Promise<T>) =>
    o.data.withSystemTx({ scope: 'billing_sync', userId, reason, trace: currentOrigin() }, fn);

  /** The linked customer, creating it in Stripe first when the user has none. */
  async function customerFor(userId: string): Promise<string> {
    const linked = await sync(userId, 'read billing customer', (tx) =>
      loadBillingCustomerId(tx, userId),
    );
    if (linked !== null) return linked;
    // Stripe replays the same customer for this key (24 h), so a retry creates no second one.
    const created = await viaStripe('create_customer', () =>
      o.stripe.createCustomer(userId, `autopilot:customer:${userId}`),
    );
    return sync(userId, 'link billing customer', (tx) => linkBillingCustomer(tx, userId, created));
  }

  /** On, or unreadable, means hidden: a read error is the safe side (T-933 section 4). */
  async function linksOff(userId: string, client: 'ios' | 'android'): Promise<boolean> {
    try {
      return await o.data.withUserTx(userId, (tx) => anySwitchOn(tx, [SWITCH_FOR[client]]));
    } catch {
      return true;
    }
  }
  async function requireLinksOn(userId: string, client: 'ios' | 'android'): Promise<void> {
    if (await linksOff(userId, client)) throw new AppError('forbidden', 'purchase_links_off');
  }
  /** One audit row per app link-out: the client and product, never a token. */
  async function recordLinkOut(userId: string, client: string, product: string): Promise<void> {
    await sync(userId, 'record billing link-out', (tx) =>
      writeAudit(tx, {
        userId,
        actor: `user:${userId}`,
        action: 'billing.link_out',
        target: { type: 'billing_link_out', id: `${client}:${product}` },
      }),
    );
  }

  return {
    async checkout(userId: string, input: CheckoutInput) {
      const { product, client } = input;
      // The app's links follow the platform switch; checked first so a stale screen cannot link out.
      if (client !== undefined) await requireLinksOn(userId, client);
      const paid = await o.data.withUserTx(userId, async (tx) => {
        const e = await loadEntitlements(tx, userId);
        const sub = await loadGrantingSubscription(tx, userId, e.stripeSubscriptionId);
        return e.planKey !== 'free' || sub !== null;
      });
      if (paid) throw new AppError('conflict', 'This account already has a paid plan');
      const customerId = await customerFor(userId);
      // A double click within the same minute returns the same session.
      const minute = Math.floor(now().getTime() / 60_000);
      const url = await viaStripe('create_checkout', () =>
        o.stripe.createCheckoutSession({
          customerId,
          userId,
          priceLookupKey: PRICE_FOR[product],
          successUrl: page(
            client === undefined ? '?checkout=success' : '?checkout=success&from=app',
          ),
          cancelUrl: page('?checkout=cancel'),
          idempotencyKey: `autopilot:checkout:${userId}:${String(minute)}`,
        }),
      );
      if (client !== undefined) await recordLinkOut(userId, client, product);
      return { url };
    },

    async portal(userId: string, client?: 'ios' | 'android') {
      if (client !== undefined) {
        // Manage payment is a link too: the platform switch hides it with the others.
        await requireLinksOn(userId, client);
        // The app never falls back to the web configuration, which may allow plan switching.
        if (o.portalConfigMobile === undefined)
          throw new AppError('unavailable', 'Billing is not available in the app yet');
      }
      const customerId = await sync(userId, 'open billing portal', async (tx) => {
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
        o.stripe.createPortalSession(
          customerId,
          page(''),
          client === undefined ? undefined : o.portalConfigMobile,
        ),
      );
      return { url };
    },
  };
}

/** Each platform's links are on only when its switch is off and readable (a read error hides them). */
async function purchaseLinks(tx: Tx): Promise<{ ios: boolean; android: boolean }> {
  try {
    const ios = await anySwitchOn(tx, [SWITCH_FOR.ios]);
    const android = await anySwitchOn(tx, [SWITCH_FOR.android]);
    return { ios: !ios, android: !android };
  } catch {
    return { ios: false, android: false };
  }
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
    checkout: (userId, input) => configured().checkout(userId, input),
    portal: (userId, client) => configured().portal(userId, client),
    async get(tx, userId) {
      const t = db(tx);
      const links = await purchaseLinks(t);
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
        purchaseLinks: links,
      };
    },
  };
}
