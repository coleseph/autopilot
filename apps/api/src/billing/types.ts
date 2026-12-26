import type { BillingView, CheckoutInput } from '@autopilot/contracts';
/** Opaque RLS-scoped transaction handle (deps.UserTx); structural to avoid an import cycle with deps.ts. */
type UserTx = object;

/** Billing (T-508): the read view, the Stripe webhook, Checkout and the Customer Portal. */
export interface BillingService {
  get(tx: UserTx, userId: string): Promise<BillingView>;
  /** Verify, store and queue one Stripe webhook (no user transaction; throws 400 when invalid). */
  receiveStripeEvent(rawBody: Buffer | undefined, signature: string | undefined): Promise<void>;
  /**
   * A Stripe Checkout URL for the product (no open transaction: calls Stripe). 409 when the account
   * already has a paid plan, 503 when Stripe fails. An app request (`input.client`) is refused with
   * 403 `purchase_links_off` while that platform's switch is on or unreadable (T-933).
   */
  checkout(userId: string, input: CheckoutInput): Promise<{ url: string }>;
  /**
   * A Customer Portal URL (step-up checked by the route). 409 when there is no customer yet. From the
   * app (`client` set) it needs that platform's purchase links on (403 `purchase_links_off`) and uses the
   * mobile portal configuration, answering 503 when that is unset (T-933).
   */
  portal(userId: string, client?: 'ios' | 'android'): Promise<{ url: string }>;
}
