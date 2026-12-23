/**
 * Server-side calls for Settings > Billing (T-723, T-508). The plan, its limits and the
 * subscription come from `GET /v1/billing`; checkout and the customer portal return a Stripe-hosted
 * URL the page navigates to. No plan or limit is ever sent from here, and the portal needs a fresh
 * step-up that the API enforces.
 */
import {
  billingCheckout,
  billingGet,
  billingPortal,
  callRoute,
  type BillingView,
} from '@autopilot/contracts';
import { call, type Outcome, type SupportApiDeps } from './support-api.js';

export type { BillingView };

export function loadBilling(deps: SupportApiDeps): Promise<Outcome<BillingView>> {
  return call(deps, (opts) => callRoute(billingGet, undefined, opts));
}

/** Stripe Checkout URL for the monthly Pro plan. */
export function startCheckout(deps: SupportApiDeps): Promise<Outcome<string>> {
  return call(
    deps,
    async (opts) =>
      (await callRoute(billingCheckout, { body: { product: 'pro_monthly' } }, opts)).url,
  );
}

/** Stripe Customer Portal URL. Step-up: pass the step-up cookie from `redeemStepUp`. */
export function openPortal(deps: SupportApiDeps, stepUpCookie = ''): Promise<Outcome<string>> {
  return call(
    deps,
    async (opts) => (await callRoute(billingPortal, undefined, opts)).url,
    stepUpCookie,
  );
}
