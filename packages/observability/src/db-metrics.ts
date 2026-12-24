/**
 * Metrics fed by the data layer (T-718 §4.1). `review.ready.latency` is the accept-to-review SLO
 * indicator: seconds from entering `queued` to entering `awaiting_review` (lane review) or
 * `auto_ready` (lane auto). packages/db measures it inside the transition and reports it only after
 * commit, through the observer installed here, so a rolled-back transition gives no sample.
 */
import { observePoolWait, observeReviewReady } from '@autopilot/db';
import { defineHistogram } from './metrics.js';

/** Seconds, up to a day; the SLO edge (15 minutes) is a bucket edge. */
export const REVIEW_READY_BUCKETS_S = [
  30, 60, 120, 300, 600, 900, 1200, 1800, 3600, 7200, 21_600, 86_400,
];

export const reviewReadyLatency = defineHistogram({
  name: 'review.ready.latency',
  description: 'Time from queued to ready for review, by lane',
  unit: 's',
  attributes: ['lane'],
  boundaries: REVIEW_READY_BUCKETS_S,
});

/** Milliseconds a caller waited for a pooled connection; the top bucket is the largest configured wait. */
export const POOL_WAIT_BUCKETS_MS = [1, 5, 25, 100, 250, 500, 1000, 2500, 5000, 10_000];

/** T-806: pool acquire wait. A `timeout` is a request that got a 503 because the pool was exhausted. */
export const dbPoolWait = defineHistogram({
  name: 'db.pool.wait',
  description: 'Time waiting for a pooled database connection, by outcome',
  unit: 'ms',
  attributes: ['outcome'],
  outcomes: ['ok', 'timeout'],
  boundaries: POOL_WAIT_BUCKETS_MS,
});

/** Connects the data layer's observers to the histograms (initMetrics does this). */
export function bindDbMetrics(): () => void {
  observeReviewReady((lane, seconds) => {
    reviewReadyLatency.record(seconds, { lane });
  });
  observePoolWait((outcome, waitMs) => {
    dbPoolWait.record(waitMs, { outcome });
  });
  return () => {
    observeReviewReady(null);
    observePoolWait(null);
  };
}
