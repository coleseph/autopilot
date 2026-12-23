/**
 * The `ops.metrics_snapshot` scheduled job (T-718 D5, section 3.4). Once a minute, one read through
 * `app_ops_snapshot` (scope `ops_metrics`, aggregates only) sets the database gauges. The maps are
 * keyed by the catalogs the read passes in, and checked again here, so an attribute value is always
 * a catalog token. Every topic is set each run (0 when drained), so a drained queue does not keep
 * reporting its last count.
 */
import { OUTBOX_TOPICS, SCHEDULED_JOBS } from '@autopilot/contracts';
import { readOpsSnapshot, type DataAccess, type OpsSnapshot } from '@autopilot/db';
import { currentTraceId, defineGauge } from '@autopilot/observability';
import { randomUUID } from 'node:crypto';

/**
 * The job runs on whichever general task holds its lease, so a value is reported for 90 s (one
 * period and a half) and then dropped: a task that lost the lease stops reporting its old numbers,
 * and a stopped snapshot shows as missing data (the ops-snapshot-missing alarm).
 */
export const SNAPSHOT_TTL_MS = 90_000;

export const outboxOldestPending = defineGauge({
  name: 'outbox.oldest_pending_seconds',
  description: 'Age of the oldest due pending outbox row',
  unit: 's',
  attributes: [],
  ttlMs: SNAPSHOT_TTL_MS,
});
export const outboxPending = defineGauge({
  name: 'outbox.pending',
  description: 'Pending outbox rows by topic',
  unit: '1',
  attributes: ['topic'],
  ttlMs: SNAPSHOT_TTL_MS,
});
export const outboxDead = defineGauge({
  name: 'outbox.dead',
  description: 'Outbox rows the dispatcher gave up on',
  unit: '1',
  attributes: [],
  ttlMs: SNAPSHOT_TTL_MS,
});
export const schedulerLastOkAge = defineGauge({
  name: 'scheduler.last_ok_age_seconds',
  description: 'Seconds since each job last ran to completion',
  unit: 's',
  attributes: ['job'],
  ttlMs: SNAPSHOT_TTL_MS,
});
export const boardsFreshRatio = defineGauge({
  name: 'discovery.boards_fresh_ratio',
  description: 'Share of active boards refreshed within twice their cadence, 0 to 1',
  unit: '1',
  attributes: [],
  ttlMs: SNAPSHOT_TTL_MS,
});
export const reviewBacklogOldest = defineGauge({
  name: 'review.backlog_oldest_seconds',
  description: 'Age of the oldest application waiting in queued or drafting',
  unit: 's',
  attributes: [],
  ttlMs: SNAPSHOT_TTL_MS,
});

const isJob = (name: string): name is keyof typeof SCHEDULED_JOBS =>
  Object.prototype.hasOwnProperty.call(SCHEDULED_JOBS, name);

/** Sets every gauge from one snapshot. With no active boards the ratio is 1 (nothing is stale). */
export function setOpsGauges(s: OpsSnapshot): void {
  outboxOldestPending.set(s.oldestPendingSeconds, {});
  outboxDead.set(s.dead, {});
  for (const topic of OUTBOX_TOPICS) outboxPending.set(s.pendingByTopic[topic] ?? 0, { topic });
  for (const [job, age] of Object.entries(s.lastOkAgeByJob))
    if (isJob(job)) schedulerLastOkAge.set(age, { job });
  boardsFreshRatio.set(s.boardsActive === 0 ? 1 : s.boardsFresh / s.boardsActive, {});
  reviewBacklogOldest.set(s.backlogOldestSeconds, {});
}

export interface OpsSnapshotDeps {
  readonly data: DataAccess;
}

export async function runOpsSnapshot(deps: OpsSnapshotDeps): Promise<OpsSnapshot> {
  const snapshot = await deps.data.withSystemTx(
    {
      scope: 'ops_metrics',
      reason: 'read operations gauges',
      traceId: currentTraceId() ?? randomUUID(),
    },
    (tx) => readOpsSnapshot(tx),
  );
  setOpsGauges(snapshot);
  return snapshot;
}
