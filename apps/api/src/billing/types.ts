import type { BillingProduct, BillingView } from '@autopilot/contracts';
/** Opaque RLS-scoped transaction handle (deps.UserTx); structural to avoid an import cycle with deps.ts. */
type UserTx = object;

/** Billing (T-508): the read view, the Stripe webhook, Checkout and the Customer Portal. */
export interface BillingService {
  get(tx: UserTx, userId: string): Promise<BillingView>;
  /** Verify, store and queue one Stripe webhook (no user transaction; throws 400 when invalid). */
  receiveStripeEvent(rawBody: Buffer | undefined, signature: string | undefined): Promise<void>;
  /**
   * A Stripe Checkout URL for the product (no open transaction: calls Stripe). 409 when the account
   * already has a paid plan, 503 when Stripe fails.
   */
  checkout(userId: string, product: BillingProduct, traceId: string): Promise<{ url: string }>;
  /** A Customer Portal URL (step-up checked by the route). 409 when there is no customer yet. */
  portal(userId: string, traceId: string): Promise<{ url: string }>;
}
