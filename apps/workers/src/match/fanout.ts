/**
 * The `match.fanout` scheduled job (T-705 section 5). Each call of `app_match_fanout` is its own
 * `match_fanout` system transaction (one statement, one audit row), so a long run commits as it
 * goes. It stops when a call enqueues less than a full batch, when the signal aborts, or after
 * `maxBatches` calls; whatever is left rolls to the next run, stalest first.
 */
import {
  matchFanoutBatch,
  MATCH_FANOUT_BATCH,
  MATCH_FANOUT_INACTIVE_DAYS,
  type DataAccess,
} from '@autopilot/db';
import { currentTraceId } from '@autopilot/observability';
import { randomUUID } from 'node:crypto';

/** 20 × 500 = 10,000 profiles per run (design section 5). */
export const MATCH_FANOUT_MAX_BATCHES = 20;

export interface MatchFanoutDeps {
  readonly data: DataAccess;
  /** The gateway's per-user daily budget: users already at it are skipped (T-705 D7). */
  readonly userLimitMicros: number;
  readonly batch?: number;
  readonly maxBatches?: number;
  readonly inactiveDays?: number;
}

export interface MatchFanoutSummary {
  readonly batches: number;
  readonly enqueued: number;
  /** From the first call: every call sees the same skipped profiles, so they are not summed. */
  readonly skippedInactive: number;
  readonly skippedBudget: number;
}

export async function runMatchFanout(
  deps: MatchFanoutDeps,
  opts: { readonly signal?: AbortSignal } = {},
): Promise<MatchFanoutSummary> {
  const batch = deps.batch ?? MATCH_FANOUT_BATCH;
  const maxBatches = deps.maxBatches ?? MATCH_FANOUT_MAX_BATCHES;
  const traceId = currentTraceId() ?? randomUUID();
  let batches = 0;
  let enqueued = 0;
  let skippedInactive = 0;
  let skippedBudget = 0;
  while (batches < maxBatches && opts.signal?.aborted !== true) {
    const counts = await deps.data.withSystemTx(
      { scope: 'match_fanout', reason: 'enqueue due match runs', traceId },
      (tx) =>
        matchFanoutBatch(tx, {
          batch,
          inactiveDays: deps.inactiveDays ?? MATCH_FANOUT_INACTIVE_DAYS,
          userLimitMicros: deps.userLimitMicros,
        }),
    );
    if (batches === 0) ({ skippedInactive, skippedBudget } = counts);
    batches += 1;
    enqueued += counts.enqueued;
    if (counts.enqueued < batch) break;
  }
  return { batches, enqueued, skippedInactive, skippedBudget };
}
