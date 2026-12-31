/**
 * The posting detail queue (T-821, docs/design/T-821.md). A board's list step stores every posting
 * from the list and queues the ones whose form, pay or text still has to be read; a detail batch
 * reads up to a handful of one board's postings and commits them in one transaction.
 *
 * Fencing (D6). A detail commit holds no board lease. It is fenced by the queue rows' own lease
 * number (drawn from one sequence, so never issued twice), by the listing hash the row was claimed
 * with, and by a `FOR SHARE` lock on the board row, which orders it against any list commit. It can
 * only UPDATE the detail columns of an open job: it never inserts a job, never closes or reopens
 * one and never writes the board row.
 *
 * Lock order for every writer: board, then jobs by id, then queue rows by id.
 *
 * Call inside withSystemTx(scope 'discovery').
 */
import { sql } from 'drizzle-orm';
import { jsonRows } from './json-rows.js';
import { clockAt } from './crawl-hold.js';
import { uuidArray } from './sql-arrays.js';
import type { Tx } from './tx.js';

export type DetailReason = 'new' | 'changed' | 'sweep';
export type DetailState = 'waiting' | 'given_up' | 'gone';

/** What the connector needs to fetch one posting's detail: ids only, never text (D7). */
export interface DetailRef {
  readonly v: 1;
  readonly slug: string;
  readonly id: string;
}

/** A third unreadable answer ends the row in `given_up`. */
export const DETAIL_GIVE_UP_AFTER = 3;
/** A job counted missing by a listing is not asked for until the closure rule has decided. */
const DETAIL_MISSING_HOLD_HOURS = 6;

const PRIORITY: Readonly<Record<DetailReason, number>> = { new: 1, changed: 2, sweep: 3 };

export interface DetailEnqueue {
  readonly externalId: string;
  readonly listingHash: string;
  readonly ref: DetailRef;
  readonly reason: DetailReason;
  /** Someone wants this posting (D5): it goes to the front. */
  readonly wanted?: boolean;
}

/**
 * Queues the details one listing wants, in the listing's own transaction (fenced on the board's
 * lease), after the jobs were upserted. One statement.
 *
 * - A posting whose listing hash differs from the queued one is a new piece of work: the row goes
 *   back to `waiting` with a new lease number, which cancels a read in flight for the old listing.
 * - The same listing only raises the priority. A read in progress and the unreadable count are
 *   left alone, except that a sweep gives a row in a final state one more try.
 * - The reason only gets stronger (new, then changed, then sweep), so a given-up `changed` row that
 *   a sweep retries still reads as `changed` and its old form never counts as ready.
 */
export async function enqueueDetails(
  tx: Tx,
  input: {
    readonly boardId: string;
    readonly sourceId: string;
    readonly entries: readonly DetailEnqueue[];
    readonly now?: Date | null | undefined;
  },
): Promise<number> {
  const byId = new Map(input.entries.map((e) => [e.externalId, e]));
  const entries = [...byId.values()];
  if (entries.length === 0) return 0;
  const at = clockAt(input.now);
  const rows = entries.map((e) => ({
    external_id: e.externalId,
    listing_hash: e.listingHash,
    ref: e.ref,
    reason: e.reason,
    priority: e.wanted === true ? 0 : PRIORITY[e.reason],
  }));
  const r = await tx.execute(sql`
    INSERT INTO posting_detail_queue AS q
      (job_id, board_id, crawl_lane, host_key, detail_ref, listing_hash, reason, priority,
       queued_at, claim_at, lease_seq)
    SELECT j.id, b.id, b.crawl_lane, b.host_key, e.ref, e.listing_hash, e.reason, e.priority,
           ${at}, ${at}, nextval('posting_detail_lease_seq')
      FROM jsonb_to_recordset(${jsonRows(rows)}::jsonb)
             AS e(external_id text, listing_hash text, ref jsonb, reason text, priority smallint)
      JOIN jobs j ON j.source_id = ${input.sourceId} AND j.external_id = e.external_id
                 AND j.board_id = ${input.boardId}
      JOIN company_boards b ON b.id = ${input.boardId}
     WHERE b.crawl_lane IS NOT NULL AND b.host_key IS NOT NULL
     ORDER BY j.id
    ON CONFLICT (job_id) DO UPDATE SET
      detail_ref = EXCLUDED.detail_ref,
      listing_hash = EXCLUDED.listing_hash,
      priority = least(q.priority, EXCLUDED.priority),
      reason = CASE WHEN 'new' IN (q.reason, EXCLUDED.reason) THEN 'new'
                    WHEN 'changed' IN (q.reason, EXCLUDED.reason) THEN 'changed'
                    ELSE 'sweep' END,
      state = CASE WHEN q.listing_hash IS DISTINCT FROM EXCLUDED.listing_hash
                     OR EXCLUDED.reason = 'sweep' THEN 'waiting' ELSE q.state END,
      claim_at = CASE WHEN q.listing_hash IS DISTINCT FROM EXCLUDED.listing_hash
                        OR (q.state <> 'waiting' AND EXCLUDED.reason = 'sweep')
                      THEN EXCLUDED.claim_at ELSE q.claim_at END,
      unreadable_count = CASE
        WHEN q.listing_hash IS DISTINCT FROM EXCLUDED.listing_hash THEN 0
        WHEN q.state <> 'waiting' AND EXCLUDED.reason = 'sweep' THEN ${DETAIL_GIVE_UP_AFTER - 1}
        ELSE q.unreadable_count END,
      transit_failures = CASE WHEN q.listing_hash IS DISTINCT FROM EXCLUDED.listing_hash
                              THEN 0 ELSE q.transit_failures END,
      lease_seq = CASE WHEN q.listing_hash IS DISTINCT FROM EXCLUDED.listing_hash
                       THEN EXCLUDED.lease_seq ELSE q.lease_seq END,
      leased_by = CASE WHEN q.listing_hash IS DISTINCT FROM EXCLUDED.listing_hash
                       THEN NULL ELSE q.leased_by END,
      lease_until = CASE WHEN q.listing_hash IS DISTINCT FROM EXCLUDED.listing_hash
                         THEN NULL ELSE q.lease_until END`);
  return r.rowCount ?? 0;
}

/**
 * Drops queue rows that were never read, and forgets the listing hash of their jobs. The hash is
 * what tells the next listing that a posting is unchanged; with it gone, a posting that comes back
 * (a reopened job, a board no longer retired) is stored and queued again, so a form stored for an
 * older listing never counts as read for this one. The caller holds the jobs' row locks, or takes
 * none after this (lock order: board, jobs by id, queue rows by id).
 */
export async function dropUnreadDetails(tx: Tx, jobIds: readonly string[]): Promise<void> {
  if (jobIds.length === 0) return;
  const ids = uuidArray([...jobIds].sort());
  await tx.execute(sql`
    WITH locked AS (SELECT id FROM jobs WHERE id = ANY(${ids}) ORDER BY id FOR UPDATE),
         dropped AS (DELETE FROM posting_detail_queue q USING locked l
                      WHERE q.job_id = l.id RETURNING q.job_id)
    UPDATE jobs SET listing_hash = NULL WHERE id IN (SELECT job_id FROM dropped)`);
}

/**
 * The closure pass's part (D4), in the listing's transaction: a job counted missing is not asked
 * for until the closure rule has decided, and a closed job's row goes (`dropUnreadDetails`).
 */
export async function holdMissingDetails(
  tx: Tx,
  input: { readonly missingJobIds: readonly string[]; readonly closedJobIds: readonly string[] },
): Promise<void> {
  await dropUnreadDetails(tx, input.closedJobIds);
  if (input.missingJobIds.length > 0)
    await tx.execute(sql`UPDATE posting_detail_queue
      SET claim_at = greatest(claim_at, now() + make_interval(hours => ${DETAIL_MISSING_HOLD_HOURS}))
      WHERE job_id = ANY(${uuidArray([...input.missingJobIds].sort())}) AND state = 'waiting'`);
}

/**
 * SQL over a `jobs` row aliased `j` (D8): true when the stored form may be used, which is when the
 * job has no queue row, or only a sweep of a form that was read before. A posting still being
 * read, one that answered 404, and one whose read was given up all make it false, so a reader that
 * joins `form_schemas` on it never loads a form from an older listing.
 */
export const FORM_USABLE_J = sql`NOT EXISTS (
  SELECT 1 FROM posting_detail_queue dq
   WHERE dq.job_id = j.id
     AND NOT (dq.state = 'waiting' AND dq.reason = 'sweep' AND j.form_schema_id IS NOT NULL))`;

/**
 * The stored form of a job when it may be used, else null: what a record of a submit names as the
 * form it was made with. Works under any role that may read `jobs` and the queue.
 */
export async function usableFormSchemaId(tx: Tx, jobId: string): Promise<string | null> {
  const r = await tx.execute<{ id: string | null }>(sql`
    SELECT j.form_schema_id AS id FROM jobs j WHERE j.id = ${jobId} AND ${FORM_USABLE_J}`);
  return r.rows[0]?.id ?? null;
}

/** What a reader may do with a job's application form (D8). */
export type PostingFormState = 'ready' | 'reading' | 'on_page' | 'gone';

/** Pure: the reader's answer from the queue row and whether a form is stored. */
export function formStateOf(
  row: { readonly state: DetailState; readonly reason: DetailReason } | null,
  hasStoredForm: boolean,
): PostingFormState {
  if (row === null) return hasStoredForm ? 'ready' : 'on_page';
  if (row.state === 'gone') return 'gone';
  // A stored form here is from an older listing: it is never used.
  if (row.state === 'given_up') return 'on_page';
  return row.reason === 'sweep' && hasStoredForm ? 'ready' : 'reading';
}

/**
 * The one definition of "is this job's form still being read" (D8). Works under any role that may
 * read `jobs` and the queue. Null when there is no such job.
 */
export async function postingFormState(tx: Tx, jobId: string): Promise<PostingFormState | null> {
  const r = await tx.execute<{
    has_form: boolean;
    state: DetailState | null;
    reason: DetailReason | null;
  }>(sql`
    SELECT (j.form_schema_id IS NOT NULL) AS has_form, q.state, q.reason
      FROM jobs j LEFT JOIN posting_detail_queue q ON q.job_id = j.id
     WHERE j.id = ${jobId}`);
  const row = r.rows[0];
  if (row === undefined) return null;
  return formStateOf(
    row.state === null || row.reason === null ? null : { state: row.state, reason: row.reason },
    row.has_form,
  );
}

/**
 * The form state of an application's job, as its owner (D8, the draft workflow). Null when the
 * user has no such application; `ready` when it has no job (the draft then says so itself).
 */
export async function applicationFormState(
  tx: Tx,
  userId: string,
  applicationId: string,
): Promise<PostingFormState | null> {
  const r = await tx.execute<{ job_id: string | null }>(
    sql`SELECT job_id FROM applications WHERE id = ${applicationId} AND user_id = ${userId}`,
  );
  const row = r.rows[0];
  if (row === undefined) return null;
  if (row.job_id === null) return 'ready';
  return (await postingFormState(tx, row.job_id)) ?? 'ready';
}
