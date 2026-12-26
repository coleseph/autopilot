/**
 * The only module that imports the Stripe SDK (Semgrep rule autopilot.stripe-sdk-boundary).
 *
 * - The API version is pinned to the SDK's own, so a dashboard upgrade cannot change shapes under us.
 * - The key is a restricted key (design section 10). It is read from Secrets Manager by the caller and
 *   never logged.
 * - Every write carries an idempotency key, so a retried workflow step never cancels or refunds twice.
 */
import Stripe from 'stripe';
import {
  IdempotencyKeySchema,
  STRIPE_HOSTED_URL,
  MeterIdentifierSchema,
  StripeCustomerIdSchema,
  StripeSubscriptionIdSchema,
  UserIdSchema,
  type RefundOutcome,
  type StripePort,
  type StripeSubscriptionSnapshot,
} from './port.js';

export interface StripeAdapterOptions {
  readonly secretKey: string;
  /** Network timeout per request; Stripe's own default is 80 s, too long for a workflow step. */
  readonly timeoutMs?: number;
}

const PAGE = 100;

function cardOf(pm: string | Stripe.PaymentMethod | null | undefined): string | null {
  if (pm === null || pm === undefined || typeof pm === 'string') return null;
  return pm.card?.fingerprint ?? null;
}

function periodEndOf(sub: Stripe.Subscription): Date | null {
  // Since API 2025-03-31 the period lives on the items; take the latest one.
  let max: number | null = null;
  for (const item of sub.items.data) {
    if (max === null || item.current_period_end > max) max = item.current_period_end;
  }
  return max === null ? null : new Date(max * 1000);
}

function lookupKeyOf(sub: Stripe.Subscription): string | null {
  // One price per subscription in our catalog; more than one is not ours to interpret.
  if (sub.items.data.length !== 1) return null;
  return sub.items.data[0]?.price.lookup_key ?? null;
}

function hosted(url: string | null): string {
  if (url === null || !STRIPE_HOSTED_URL.test(url))
    throw new Error('unexpected Stripe session URL');
  return url;
}

export function createStripeAdapter(options: StripeAdapterOptions): StripePort {
  const stripe = new Stripe(options.secretKey, {
    maxNetworkRetries: 2,
    timeout: options.timeoutMs ?? 20_000,
    telemetry: false,
  });

  async function customerDefaultCard(customerId: string): Promise<string | null> {
    const customer = await stripe.customers.retrieve(customerId, {
      expand: ['invoice_settings.default_payment_method'],
    });
    if (customer.deleted === true) return null;
    return cardOf(customer.invoice_settings.default_payment_method);
  }

  return {
    async listSubscriptions(customerId) {
      const customer = StripeCustomerIdSchema.parse(customerId);
      const out: StripeSubscriptionSnapshot[] = [];
      let fallback: string | null | undefined;
      for await (const sub of stripe.subscriptions.list({
        customer,
        status: 'all',
        limit: PAGE,
        expand: ['data.default_payment_method'],
      })) {
        let card = cardOf(sub.default_payment_method);
        if (card === null) {
          fallback ??= await customerDefaultCard(customer);
          card = fallback;
        }
        out.push({
          id: sub.id,
          customerId: customer,
          status: sub.status,
          priceLookupKey: lookupKeyOf(sub),
          periodEnd: periodEndOf(sub),
          cancelAtPeriodEnd: sub.cancel_at_period_end,
          cardFingerprint: card,
        });
      }
      return out;
    },

    async cancelSubscription(subscriptionId, idempotencyKey) {
      const id = StripeSubscriptionIdSchema.parse(subscriptionId);
      const current = await stripe.subscriptions.retrieve(id);
      if (current.status === 'canceled' || current.status === 'incomplete_expired') return;
      await stripe.subscriptions.cancel(
        id,
        { prorate: true, invoice_now: false },
        { idempotencyKey: IdempotencyKeySchema.parse(idempotencyKey) },
      );
    },

    async refundLatestInvoice(subscriptionId, idempotencyKey): Promise<RefundOutcome> {
      const id = StripeSubscriptionIdSchema.parse(subscriptionId);
      const key = IdempotencyKeySchema.parse(idempotencyKey);
      const sub = await stripe.subscriptions.retrieve(id);
      const invoiceId =
        typeof sub.latest_invoice === 'string' ? sub.latest_invoice : sub.latest_invoice?.id;
      if (invoiceId === undefined) return 'nothing_to_refund';
      const payments = await stripe.invoicePayments.list({
        invoice: invoiceId,
        status: 'paid',
        limit: 10,
      });
      let refunded = false;
      for (const p of payments.data) {
        const intent = p.payment.payment_intent;
        const intentId = typeof intent === 'string' ? intent : intent?.id;
        if (intentId === undefined) continue;
        await stripe.refunds.create(
          { payment_intent: intentId, reason: 'duplicate' },
          { idempotencyKey: `${key}:${intentId}`.slice(0, 255) },
        );
        refunded = true;
      }
      return refunded ? 'refunded' : 'nothing_to_refund';
    },

    async createCustomer(userId, idempotencyKey) {
      const c = await stripe.customers.create(
        { metadata: { user_id: userId } },
        { idempotencyKey: IdempotencyKeySchema.parse(idempotencyKey) },
      );
      return StripeCustomerIdSchema.parse(c.id);
    },

    async createCheckoutSession(input) {
      const prices = await stripe.prices.list({
        lookup_keys: [input.priceLookupKey],
        active: true,
        limit: 1,
      });
      const price = prices.data[0];
      if (price === undefined) throw new Error('no active price for the lookup key');
      const session = await stripe.checkout.sessions.create(
        {
          mode: 'subscription',
          customer: StripeCustomerIdSchema.parse(input.customerId),
          client_reference_id: input.userId,
          line_items: [{ price: price.id, quantity: 1 }],
          success_url: input.successUrl,
          cancel_url: input.cancelUrl,
          subscription_data: { metadata: { user_id: input.userId } },
        },
        { idempotencyKey: IdempotencyKeySchema.parse(input.idempotencyKey) },
      );
      return hosted(session.url);
    },

    async createPortalSession(customerId, returnUrl, configurationId) {
      const session = await stripe.billingPortal.sessions.create({
        customer: StripeCustomerIdSchema.parse(customerId),
        return_url: returnUrl,
        ...(configurationId === undefined ? {} : { configuration: configurationId }),
      });
      return hosted(session.url);
    },

    async reportMeterEvent(e) {
      if (!Number.isSafeInteger(e.value) || e.value <= 0) throw new Error('meter value');
      await stripe.billing.meterEvents.create(
        {
          event_name: e.eventName,
          payload: {
            stripe_customer_id: StripeCustomerIdSchema.parse(e.customerId),
            value: String(e.value),
          },
          identifier: MeterIdentifierSchema.parse(e.identifier),
          timestamp: Math.floor(e.timestamp.getTime() / 1000),
        },
        { idempotencyKey: `autopilot:meter:${e.identifier}` },
      );
    },

    async customersForUser(userId) {
      const user = UserIdSchema.parse(userId);
      const out: string[] = [];
      // Search is eventually consistent (about a minute), which a nightly reconcile tolerates.
      for await (const c of stripe.customers.search({
        query: `metadata['user_id']:'${user}'`,
        limit: PAGE,
      })) {
        out.push(StripeCustomerIdSchema.parse(c.id));
      }
      return out;
    },
  };
}
