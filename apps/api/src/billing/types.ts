import type { BillingView } from '@autopilot/contracts';
/** Opaque RLS-scoped transaction handle (deps.UserTx); structural to avoid an import cycle with deps.ts. */
type UserTx = object;

/** Billing (T-508). Part 1 serves the read view; checkout, portal and the webhook follow. */
export interface BillingService {
  get(tx: UserTx, userId: string): Promise<BillingView>;
}
