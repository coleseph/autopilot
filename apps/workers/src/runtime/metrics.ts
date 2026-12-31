/**
 * Worker instruments (T-718 section 3.2). They sit beside the existing log lines, which stay
 * (D4): the alarms on `outbox.dead` and `scheduler.stale` keep reading the logs.
 */
import { DURATION_BUCKETS_MS, defineCounter, defineHistogram } from '@autopilot/observability';

/** Longer jobs and workflows: up to 30 minutes, in ms. */
const LONG_BUCKETS_MS = [...DURATION_BUCKETS_MS, 60_000, 300_000, 600_000, 1_800_000];

export const outboxDeliveries = defineCounter({
  name: 'outbox.deliveries',
  description: 'Outbox deliveries by topic and outcome',
  unit: '1',
  attributes: ['topic', 'outcome'],
  outcomes: ['ok', 'failed', 'dead', 'lease_lost'],
  rollups: [['outcome']],
});

/**
 * A claimed row with no trace carrier (T-805 section 4): written before enqueueOutbox required one.
 * Rows age out in 7 days; the contract step that makes the read schema require `trace` waits for
 * this to stay at zero.
 */
export const outboxTraceMissing = defineCounter({
  name: 'outbox.trace_missing',
  description: 'Outbox rows claimed without a trace carrier, by topic',
  unit: '1',
  attributes: ['topic'],
});

/** T-810: per-topic dead hooks (a dead draft delivery raising needs-you) by outcome. */
export const outboxDeadHooks = defineCounter({
  name: 'outbox.dead_hooks',
  description: 'Outbox dead-row hooks by topic and outcome',
  unit: '1',
  attributes: ['topic', 'outcome'],
  outcomes: ['ok', 'failed'],
  rollups: [['outcome']],
});

export const outboxDeliveryDuration = defineHistogram({
  name: 'outbox.delivery.duration',
  description: 'Outbox handler time by topic',
  unit: 'ms',
  attributes: ['topic'],
  boundaries: LONG_BUCKETS_MS,
});

export const schedulerRuns = defineCounter({
  name: 'scheduler.runs',
  description: 'Scheduled job runs by job and outcome',
  unit: '1',
  attributes: ['job', 'outcome'],
  outcomes: ['ok', 'failed', 'lease_lost'],
  rollups: [['outcome']],
});

export const schedulerRunDuration = defineHistogram({
  name: 'scheduler.run.duration',
  description: 'Scheduled job run time by job',
  unit: 'ms',
  attributes: ['job'],
  boundaries: LONG_BUCKETS_MS,
});

export const workflowRuns = defineCounter({
  name: 'workflow.runs',
  description: 'Workflow executions (a recovery counts again) by workflow and outcome',
  unit: '1',
  attributes: ['workflow', 'outcome'],
  outcomes: ['ok', 'failed'],
  // The workflow-failures alarm sums failures over every workflow.
  rollups: [['outcome']],
});

/**
 * T-979: what the match run's model step did with the top 20 jobs: `reused` (a stored answer still
 * fits), `answered` (the model gave one), `no_answer` (a try that brought none). Counts only: no job
 * ids and no key, which is a digest over the person's titles and skills.
 */
export const matchRerankJobs = defineCounter({
  name: 'match.rerank.jobs',
  description: 'Jobs in the match rerank step by outcome',
  unit: '1',
  attributes: ['outcome'],
  outcomes: ['reused', 'answered', 'no_answer'],
  rollups: [['outcome']],
});
