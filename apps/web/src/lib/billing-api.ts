/**
 * Server-side calls for Settings > Billing (T-723, T-508). The calls live in
 * `@autopilot/app-client/billing`; web supplies its cookie transport through `call()`. The portal
 * needs a fresh step-up that the API enforces: the grant rides in the cookie passed here.
 */
import * as api from '@autopilot/app-client/billing';
import type { BillingView } from '@autopilot/app-client/billing';
import { call, type Outcome, type SupportApiDeps } from './support-api.js';

export type { BillingView };

export function loadBilling(deps: SupportApiDeps): Promise<Outcome<BillingView>> {
  return api.loadBilling((fn) => call(deps, fn));
}

/** Stripe Checkout URL for the monthly Pro plan. */
export function startCheckout(deps: SupportApiDeps): Promise<Outcome<string>> {
  return api.startCheckout((fn) => call(deps, fn));
}

/** Stripe Customer Portal URL. Step-up: pass the step-up cookie from `redeemStepUp`. */
export function openPortal(deps: SupportApiDeps, stepUpCookie = ''): Promise<Outcome<string>> {
  return api.openPortal((fn) => call(deps, fn, stepUpCookie));
}
