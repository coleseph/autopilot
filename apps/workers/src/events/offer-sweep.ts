/**
 * The sweep of overdue waitlist offers (T-837 part 3c, W2's condition). Every two minutes one system
 * transaction in the `event_sweep` scope moves every slot whose offer ran out to the next person in
 * its queue, or opens it again. Nothing else in the system notices an offer nobody touches. Counts
 * only: no person, slot or event id goes to the log.
 */
import { sweepEventOffers, type DataAccess } from '@autopilot/db';
import { currentOrigin } from '@autopilot/observability';

export const OFFER_SWEEP_BATCH = 100;
const OFFER_SWEEP_MAX_BATCHES = 20;

export interface OfferSweepResult {
  readonly moved: number;
  /** True when the batch cap stopped the run before it ran dry. */
  readonly more: boolean;
}

export async function runEventOfferSweep(deps: {
  readonly data: DataAccess;
  readonly batch?: number;
  readonly maxBatches?: number;
}): Promise<OfferSweepResult> {
  const batch = deps.batch ?? OFFER_SWEEP_BATCH;
  const maxBatches = deps.maxBatches ?? OFFER_SWEEP_MAX_BATCHES;
  let moved = 0;
  for (let i = 0; i < maxBatches; i += 1) {
    const n = await deps.data.withSystemTx(
      { scope: 'event_sweep', reason: 'move on overdue waitlist offers', trace: currentOrigin() },
      (tx) => sweepEventOffers(tx, batch),
    );
    moved += n;
    if (n < batch) return { moved, more: false };
  }
  return { moved, more: true };
}
