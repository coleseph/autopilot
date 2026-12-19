import type { BillingView } from '@autopilot/contracts';
/** Opaque RLS-scoped transaction handle (deps.UserTx); structural to avoid an import cycle with deps.ts. */
type UserTx = object;

/** Billing (T-508): the read view and the Stripe webhook; checkout and portal follow. */
export interface BillingService {
  get(tx: UserTx, userId: string): Promise<BillingView>;
  /** Verify, store and queue one Stripe webhook (no user transaction; throws 400 when invalid). */
  receiveStripeEvent(rawBody: Buffer | undefined, signature: string | undefined): Promise<void>;
}
