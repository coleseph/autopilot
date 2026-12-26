/**
 * Calls for Settings > Billing (T-723, T-508), moved from apps/web/src/lib/billing-api.ts (T-905).
 * The plan, its limits and the subscription come from `GET /v1/billing`; checkout and the customer
 * portal return a Stripe-hosted URL the screen opens. No plan or limit is ever sent from here, and
 * the portal needs a fresh step-up that the API enforces (the grant rides in the caller's `Call`).
 */
import {
  billingCheckout,
  billingGet,
  billingPortal,
  callRoute,
  type BillingView,
  type CheckoutInput,
} from '@autopilot/contracts';
import type { Call } from '../call.js';
import type { Outcome } from '../outcome.js';

export type { BillingView };

export function loadBilling(call: Call): Promise<Outcome<BillingView>> {
  return call((opts) => callRoute(billingGet, undefined, opts));
}

/** Stripe Checkout URL for the monthly Pro plan. */
export function startCheckout(call: Call): Promise<Outcome<string>> {
  return call(
    async (opts) =>
      (await callRoute(billingCheckout, { body: { product: 'pro_monthly' } }, opts)).url,
  );
}

/** Stripe Customer Portal URL. Needs a fresh step-up, otherwise `step_up_required`. */
export function openPortal(call: Call): Promise<Outcome<string>> {
  return call(async (opts) => (await callRoute(billingPortal, undefined, opts)).url);
}

/** Which store the app came from. The API applies that platform's purchase link switch (T-933). */
export type AppClient = 'ios' | 'android';

/**
 * The phone's Upgrade: Stripe Checkout for the monthly Pro plan. iOS says the store reports the US
 * storefront; Android sends the one-use Play reporting token made for this link-out (never cached).
 * The API refuses with `forbidden` (403 `purchase_links_off`) while the platform's switch is on.
 */
export function startAppCheckout(
  call: Call,
  input: { client: 'ios' } | { client: 'android'; playToken: string },
): Promise<Outcome<string>> {
  const body: CheckoutInput =
    input.client === 'ios'
      ? { product: 'pro_monthly', client: 'ios', storefront: 'USA' }
      : { product: 'pro_monthly', client: 'android', playToken: input.playToken };
  return call(async (opts) => (await callRoute(billingCheckout, { body }, opts)).url);
}

/** The phone's Manage payment. Needs a fresh step-up (the grant rides in the caller's `Call`). */
export function openAppPortal(call: Call, client: AppClient): Promise<Outcome<string>> {
  return call(async (opts) => (await callRoute(billingPortal, { query: { client } }, opts)).url);
}
