/**
 * T-827 (F-54): what goes when a job has been closed for a while.
 *
 * A job closed for `ARCHIVE_AFTER_DAYS` that nobody uses loses its text and what was read from the
 * text. The slim row stays: title, place, pay, dates and the fingerprint that finds a repost.
 *
 * The text is cleared in place and not moved to a table of its own: Postgres already stores a long
 * text outside the row, so clearing the column frees the same space, and no reader has to change.
 *
 * An archived job is a closed one without a `content_hash`. Both hashes go with the text on purpose:
 * if the posting comes back, the next listing finds no hash that matches, so it stores the posting
 * in full and every step after it runs again, as for changed text.
 *
 * Call inside withSystemTx(scope 'job_closure'). One call is one batch in one transaction.
 */
import { sql } from 'drizzle-orm';
import { clockAt } from './discovery.js';
import { uuidArray } from './sql-arrays.js';
import type { Tx } from './tx.js';

export const ARCHIVE_AFTER_DAYS = 30;
/** A model reading no job refers to is kept this long, in case the same text is posted again. */
export const ENRICHMENT_UNUSED_DAYS = 90;

/** Where a run stands: jobs that are still in use stay due, so a run walks past them. */
export interface ArchiveCursor {
  readonly closedAt: string;
  readonly id: string;
}

export interface ArchiveBatch {
  readonly looked: number;
  readonly archived: number;
  /** Null at the end. */
  readonly next: ArchiveCursor | null;
}

/**
 * Archives the next batch. The rows are locked first: an application or a saved link that arrives
 * meanwhile references the job, so it waits for this transaction, and one that was there before is
 * seen by `app_jobs_in_use`. A row that a crawl holds is left for the next run.
 */
export async function archiveClosedJobs(
  tx: Tx,
  input: {
    readonly after: ArchiveCursor | null;
    readonly limit: number;
    readonly now?: Date | undefined;
  },
): Promise<ArchiveBatch> {
  const at = clockAt(input.now);
  const after =
    input.after === null
      ? sql``
      : sql`AND (closed_at, id) > (${input.after.closedAt}::timestamptz, ${input.after.id}::uuid)`;
  const due = await tx.execute<{ id: string; closed_at: string }>(sql`
    SELECT id, closed_at::text AS closed_at FROM jobs
     WHERE closed_at IS NOT NULL AND content_hash IS NOT NULL
       AND closed_at < ${at} - make_interval(days => ${ARCHIVE_AFTER_DAYS}) ${after}
     ORDER BY closed_at, id LIMIT ${input.limit} FOR UPDATE SKIP LOCKED`);
  const last = due.rows.at(-1);
  if (last === undefined) return { looked: 0, archived: 0, next: null };
  const ids = due.rows.map((r) => r.id);
  const used = await tx.execute<{ id: string }>(
    sql`SELECT app_jobs_in_use(${uuidArray(ids)}) AS id`,
  );
  const inUse = new Set(used.rows.map((r) => r.id));
  const free = ids.filter((id) => !inUse.has(id));
  if (free.length > 0) {
    const list = uuidArray(free);
    await tx.execute(sql`DELETE FROM job_requirements WHERE job_id = ANY(${list})`);
    await tx.execute(sql`DELETE FROM job_knockouts WHERE job_id = ANY(${list})`);
    await tx.execute(sql`DELETE FROM job_embeddings WHERE job_id = ANY(${list})`);
    await tx.execute(sql`
      UPDATE jobs SET description_text = NULL, description_hash = NULL, content_hash = NULL,
             listing_hash = NULL, enriched_hash = NULL, enrich_status = 'skipped',
             enrich_level = 'none', enrich_attempts = 0
       WHERE id = ANY(${list})`);
  }
  return {
    looked: ids.length,
    archived: free.length,
    // A short batch may only mean that another worker held rows, so only an empty one ends the run.
    next: { closedAt: last.closed_at, id: last.id },
  };
}

/**
 * Deletes model readings (`job_enrichments`) that no job refers to any more. The list is read once
 * and then deleted in batches: reading it takes a pass over the jobs, deleting does not. A reading
 * that is wanted again in between costs one model call, nothing else.
 */
export async function listUnusedEnrichments(
  tx: Tx,
  input: { readonly limit: number; readonly now?: Date | undefined },
): Promise<string[]> {
  const r = await tx.execute<{ id: string }>(sql`
    SELECT e.id FROM job_enrichments e
     WHERE e.updated_at < ${clockAt(input.now)} - make_interval(days => ${ENRICHMENT_UNUSED_DAYS})
       AND NOT EXISTS (SELECT 1 FROM jobs j WHERE j.content_hash = e.content_hash)
     LIMIT ${input.limit}`);
  return r.rows.map((x) => x.id);
}

export async function deleteEnrichments(tx: Tx, ids: readonly string[]): Promise<number> {
  if (ids.length === 0) return 0;
  const r = await tx.execute(
    sql`DELETE FROM job_enrichments WHERE id = ANY(${uuidArray([...ids])})`,
  );
  return r.rowCount ?? 0;
}
