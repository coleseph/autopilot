/**
 * The operations snapshot (T-718 D5, section 3.4). Run under system scope `ops_metrics`, one
 * statement. `app_ops_snapshot` returns aggregates only: ages in seconds, counts, and maps keyed
 * by outbox topic or scheduled job name. The keys are the catalogs passed in here, never values
 * read from a row. No id, user or row leaves the function.
 */
import { OUTBOX_TOPICS, SCHEDULED_JOB_NAMES } from '@autopilot/contracts';
import { sql } from 'drizzle-orm';
import type { Tx } from './tx.js';

export interface OpsSnapshot {
  /** Age of the oldest pending outbox row that is already due; 0 when none. */
  readonly oldestPendingSeconds: number;
  /** Rows the outbox gave up on (status dead). */
  readonly dead: number;
  /** Pending rows for every catalog topic (0 when none). */
  readonly pendingByTopic: Readonly<Record<string, number>>;
  /** Seconds since each catalog job's last good run (or since its row was created, if never). */
  readonly lastOkAgeByJob: Readonly<Record<string, number>>;
  readonly boardsActive: number;
  /** Active boards with no failure since their last refresh, checked within twice their cadence. */
  readonly boardsFresh: number;
  /** Age of the oldest application in queued or drafting; 0 when none. */
  readonly backlogOldestSeconds: number;
}

const counts = (v: unknown): Record<string, number> => {
  if (v === null || typeof v !== 'object') return {};
  const out: Record<string, number> = {};
  for (const [k, n] of Object.entries(v as Record<string, unknown>))
    if (typeof n === 'number' && Number.isFinite(n)) out[k] = n;
  return out;
};

const textArray = (values: readonly string[]) =>
  sql`ARRAY(SELECT jsonb_array_elements_text(${JSON.stringify(values)}::jsonb))`;

export async function readOpsSnapshot(
  tx: Tx,
  catalog: { readonly topics: readonly string[]; readonly jobs: readonly string[] } = {
    topics: OUTBOX_TOPICS,
    jobs: SCHEDULED_JOB_NAMES,
  },
): Promise<OpsSnapshot> {
  const res = await tx.execute<{
    oldest_pending_seconds: number | null;
    dead: number | null;
    pending_by_topic: unknown;
    last_ok_age_by_job: unknown;
    boards_active: number | null;
    boards_fresh: number | null;
    backlog_oldest_seconds: number | null;
  }>(sql`SELECT * FROM app_ops_snapshot(${textArray(catalog.topics)}, ${textArray(catalog.jobs)})`);
  const row = res.rows[0];
  return {
    oldestPendingSeconds: row?.oldest_pending_seconds ?? 0,
    dead: row?.dead ?? 0,
    pendingByTopic: counts(row?.pending_by_topic),
    lastOkAgeByJob: counts(row?.last_ok_age_by_job),
    boardsActive: row?.boards_active ?? 0,
    boardsFresh: row?.boards_fresh ?? 0,
    backlogOldestSeconds: row?.backlog_oldest_seconds ?? 0,
  };
}
