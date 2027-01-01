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
  /**
   * T-933: whether this deployment lets each app show its purchase links. False while that platform's
   * kill switch is on or unreadable. Web ignores it; the app still needs the store's own answer too.
   */
  purchaseLinks: z.object({ ios: z.boolean(), android: z.boolean() }),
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
 * The checkout body (T-933 section 5). Web sends `{ product }` alone. The app adds who it is: iOS
 * claims the US storefront, Android sends the one-use Play token for this link-out. Which of these
 * a caller may send follows from its audience, which the handler checks (a web session that sends
 * `client`, or an app token that omits it, gets a 400). The storefront claim is not a security
 * boundary; it is checked and audited so an app bug shows up.
 */
const PlayToken = z
  .string()
  .min(1)
  .max(512)
  .regex(/^[\x21-\x7e]+$/);
export const CheckoutBody = z
  .object({
    product: BillingProductSchema,
    client: z.enum(['ios', 'android']).optional(),
    storefront: z.literal('USA').optional(),
    playToken: PlayToken.optional(),
  })
  .strict()
  .refine(
    (b) =>
      b.client === undefined
        ? b.storefront === undefined && b.playToken === undefined
        : b.client === 'ios'
          ? b.storefront === 'USA' && b.playToken === undefined
          : b.playToken !== undefined && b.storefront === undefined,
    { error: 'client, storefront and playToken do not fit together' },
  );
export type CheckoutInput = z.infer<typeof CheckoutBody>;

/**
 * Start a subscription with Stripe Checkout (sign-in guarantees a verified email). 409 `conflict` when the
 * account already has a paid plan; 503 `unavailable` when Stripe cannot be reached. Calls Stripe,
 * so the handler runs outside any database transaction.
 */
export const billingCheckout = defineContract({
  id: 'billing.checkout',
  method: 'POST',
  path: '/v1/billing/checkout',
  body: CheckoutBody,
  response: BillingRedirect,
  auth: withMobile({ kind: 'authenticated', audiences: ['web'] }),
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
  // T-933: the app says which store it is, so the platform's purchase link switch applies here too
  // (Manage payment is a link). Web sends nothing; the handler refuses a mismatch.
  query: z.object({ client: z.enum(['ios', 'android']).optional() }).strict(),
  response: BillingRedirect,
  auth: withMobile({ kind: 'authenticated', audiences: ['web'] }),
  stepUp: true,
  externalIo: true,
});

/** The billing routes, under their names in the route table. */
export const billingRoutes = {
  'billing.get': billingGet,
  'billing.stripe_webhook': billingStripeWebhook,
  'billing.checkout': billingCheckout,
  'billing.portal': billingPortal,
} as const;
