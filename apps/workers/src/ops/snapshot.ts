/**
 * The `ops.metrics_snapshot` scheduled job (T-718 D5, section 3.4). Once a minute, one read through
 * `app_ops_snapshot` (scope `ops_metrics`, aggregates only) sets the database gauges. Topics and job
 * names come back as map keys and are checked against the catalogs here, so an attribute value is
 * always a catalog token. A topic with nothing pending is set to 0, so a drained queue does not keep
 * reporting its last count.
 */
import { OUTBOX_TOPICS, SCHEDULED_JOBS } from '@autopilot/contracts';
import { readOpsSnapshot, type DataAccess, type OpsSnapshot } from '@autopilot/db';
import { currentTraceId, defineGauge } from '@autopilot/observability';
import { randomUUID } from 'node:crypto';

export const outboxOldestPending = defineGauge({
  name: 'outbox.oldest_pending_seconds',
  description: 'Age of the oldest due pending outbox row',
  unit: 's',
  attributes: [],
});
export const outboxPending = defineGauge({
  name: 'outbox.pending',
  description: 'Pending outbox rows by topic',
  unit: '1',
  attributes: ['topic'],
});
export const outboxDead = defineGauge({
  name: 'outbox.dead',
  description: 'Outbox rows the dispatcher gave up on',
  unit: '1',
  attributes: [],
});
export const schedulerLastOkAge = defineGauge({
  name: 'scheduler.last_ok_age_seconds',
  description: 'Seconds since each job last ran to completion',
  unit: 's',
  attributes: ['job'],
});
export const boardsFreshRatio = defineGauge({
  name: 'discovery.boards_fresh_ratio',
  description: 'Share of active boards refreshed within twice their cadence, 0 to 1',
  unit: '1',
  attributes: [],
});
export const reviewBacklogOldest = defineGauge({
  name: 'review.backlog_oldest_seconds',
  description: 'Age of the oldest application waiting in queued or drafting',
  unit: 's',
  attributes: [],
});

const TOPICS: ReadonlySet<string> = new Set(OUTBOX_TOPICS);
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

/** Topics the snapshot reported that are not in the catalog (logged by count, never by name). */
export function unknownTopics(s: OpsSnapshot): number {
  return Object.keys(s.pendingByTopic).filter((t) => !TOPICS.has(t)).length;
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
