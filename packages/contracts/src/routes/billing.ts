import { z } from 'zod';
import { defineContract, withMobile } from '../route';

/**
 * Billing (T-508, docs/design/T-508.md section 7). The plan and its limits are read from the
 * worker-written entitlements row; no request body anywhere carries a plan or a limit.
 */
export const BILLING_PLAN_KEYS = ['free', 'pro'] as const;
export const PlanKeySchema = z.enum(BILLING_PLAN_KEYS);
export type PlanKeyValue = z.infer<typeof PlanKeySchema>;

export const BillingView = z.object({
  plan: PlanKeySchema,
  catalogVersion: z.int().min(1),
  entitlements: z.object({
    dailyCap: z.int().min(0),
    weeklyCap: z.int().min(0),
    voiceMinutesMonth: z.int().min(0),
    agentDraftsWeek: z.int().min(0),
  }),
  /** The subscription granting a paid plan; null on free. */
  subscription: z
    .object({
      status: z.string().max(40),
      periodEnd: z.iso.datetime().nullable(),
      cancelAtPeriodEnd: z.boolean(),
    })
    .nullable(),
});
export type BillingView = z.infer<typeof BillingView>;

export const billingGet = defineContract({
  id: 'billing.get',
  method: 'GET',
  path: '/v1/billing',
  response: BillingView,
  auth: withMobile({ kind: 'authenticated', audiences: ['web'] }),
});

/**
 * Stripe webhook (T-508 section 4). Public; the handler verifies the Stripe-Signature over the raw
 * bytes (RAW_BODY_PATHS) and only stores the event and queues a sync. Stripe retries anything but
 * 2xx; a replayed event id is a no-op that still answers 200.
 */
export const billingStripeWebhook = defineContract({
  id: 'billing.stripe_webhook',
  method: 'POST',
  path: '/v1/webhooks/stripe',
  response: z.object({ received: z.literal(true) }),
  auth: { kind: 'public' },
  rateLimit: 'none',
  bodyLimitBytes: 256 * 1024,
});

/**
 * What the user buys (T-508 section 7). A product, never a plan: the server maps it to a Stripe
 * price lookup key, and the plan follows only from the subscription Stripe then reports.
 */
export const BILLING_PRODUCTS = ['pro_monthly'] as const;
export const BillingProductSchema = z.enum(BILLING_PRODUCTS);
export type BillingProduct = z.infer<typeof BillingProductSchema>;

/** A Stripe-hosted page (Checkout or the Customer Portal); the web app navigates to it. */
export const BillingRedirect = z.object({
  url: z.url({ protocol: /^https$/, hostname: /^(checkout|billing)\.stripe\.com$/ }),
});

/**
 * Start a subscription with Stripe Checkout (sign-in guarantees a verified email). 409 `conflict` when the
 * account already has a paid plan; 503 `unavailable` when Stripe cannot be reached. Calls Stripe,
 * so the handler runs outside any database transaction.
 */
export const billingCheckout = defineContract({
  id: 'billing.checkout',
  method: 'POST',
  path: '/v1/billing/checkout',
  body: z.object({ product: BillingProductSchema }).strict(),
  response: BillingRedirect,
  // Web only until T-933's storefront switch (purchase_links_off) gates the app.
  auth: { kind: 'authenticated', audiences: ['web'] },
  externalIo: true,
});

/**
 * Open the Stripe Customer Portal (change card, cancel). Step-up, because it changes payment
 * details. 409 `conflict` when the account has never subscribed.
 */
export const billingPortal = defineContract({
  id: 'billing.portal',
  method: 'POST',
  path: '/v1/billing/portal',
  response: BillingRedirect,
  // Web only until T-933's storefront switch (purchase_links_off) gates the app.
  auth: { kind: 'authenticated', audiences: ['web'] },
  stepUp: true,
  externalIo: true,
});
