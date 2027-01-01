/**
 * The `ops.metrics_snapshot` scheduled job (T-718 D5, section 3.4). Once a minute, one read through
 * `app_ops_snapshot` (scope `ops_metrics`, aggregates only) sets the database gauges. The maps are
 * keyed by the catalogs the read passes in, and checked again here, so an attribute value is always
 * a catalog token. Every topic is set each run (0 when drained), so a drained queue does not keep
 * reporting its last count.
 */
import { OUTBOX_TOPICS, SCHEDULED_JOBS } from '@autopilot/contracts';
import {
  dueSoonKinds,
  overdueKinds,
  PROCESSING_STAGES,
  readOpsSnapshot,
  readSendRouteHoldHours,
  readStaffQueueAges,
  readStageLag,
  type DataAccess,
  type OpsSnapshot,
} from '@autopilot/db';
import { EMBEDDING_MODEL } from '@autopilot/llm-gateway';
import { defineGauge } from '@autopilot/observability';

import { currentOrigin } from '@autopilot/observability';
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

/**
 * T-959 part 3: an open send route with no health check for 48 hours is held (nobody can send on
 * it) and nothing else says so. Hours the longest hold has lasted; alarms past a day.
 */
const sendRouteHeldHours = defineGauge({
  name: 'send_route.held_hours',
  description: 'Hours the longest-held open send route has been held for want of a health check',
  unit: '1',
  attributes: [],
  ttlMs: SNAPSHOT_TTL_MS,
});

/** T-824: the steps after the crawl (packages/db processing-stages.ts); 0 when nothing waits. */
const processingOldestWaiting = defineGauge({
  name: 'processing.oldest_waiting_seconds',
  description: 'Age of the oldest job waiting at each step after the crawl',
  unit: 's',
  attributes: ['stage'],
  ttlMs: SNAPSHOT_TTL_MS,
});

/** T-860: how many staff task kinds hold an item past its promised time; 0 when none. */
const staffQueueOverdue = defineGauge({
  name: 'staff.queue_overdue_kinds',
  description: 'Staff work queue kinds with an item past its promised time',
  unit: '1',
  attributes: [],
  ttlMs: SNAPSHOT_TTL_MS,
});

const staffQueueDueSoon = defineGauge({
  name: 'staff.queue_due_soon_kinds',
  description: 'Staff work queue kinds with an item due within a day, or already past its promise',
  unit: '1',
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
      trace: currentOrigin(),
    },
    (tx) => readOpsSnapshot(tx),
  );
  setOpsGauges(snapshot);
  sendRouteHeldHours.set(
    await deps.data.withSystemTx(
      { scope: 'ops_metrics', reason: 'read send route holds', trace: currentOrigin() },
      (tx) => readSendRouteHoldHours(tx),
    ),
    {},
  );
  // After the gauges above, so a slow read of the job table never blanks them.
  const lag = await deps.data.withSystemTx(
    { scope: 'discovery', reason: 'read processing lag', trace: currentOrigin() },
    (tx) => readStageLag(tx, EMBEDDING_MODEL),
  );
  for (const stage of PROCESSING_STAGES) processingOldestWaiting.set(lag[stage], { stage });
  const ages = await deps.data.withSystemTx(
    { scope: 'ops_metrics', reason: 'read staff queue ages', trace: currentOrigin() },
    (tx) => readStaffQueueAges(tx),
  );
  staffQueueOverdue.set(overdueKinds(ages).length, {});
  staffQueueDueSoon.set(dueSoonKinds(ages).length, {});
  return snapshot;
}
