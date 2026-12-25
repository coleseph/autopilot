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
