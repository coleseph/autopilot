import type { SponsorshipAnswer } from '@autopilot/contracts';
/** Opaque RLS-scoped transaction handle (deps.UserTx); kept structural to avoid an import cycle with deps.ts. */
type UserTx = object;

/** The seam routes use; tests inject a fake. Both run in the caller's user transaction. */
export interface SponsorshipService {
  get(tx: UserTx, company: string): Promise<SponsorshipAnswer>;
  report(
    tx: UserTx,
    userId: string,
    input: { company: string; employerId: string },
  ): Promise<{ hidden: true }>;
}
