/**
 * Job selection and bookkeeping for the enrichment batch path (T-713 part 3b, design section 5).
 * Run under system scope `discovery`, like the rest of enrichment. A job is "in a batch" while
 * `jobs.enrich_batch_id` names the llm_batches row of its set; the mark keeps the next run from
 * sending it again and is cleared when the set is collected, expires, or the job closes.
 */
import { sql } from 'drizzle-orm';
import type { Tx } from './tx.js';

export interface BatchJob {
  readonly id: string;
  readonly title: string;
  readonly descriptionText: string;
  readonly contentHash: string;
}

interface Row extends Record<string, unknown> {
  id: string;
  title: string;
  description_text: string;
  content_hash: string;
}

const toJob = (r: Row): BatchJob => ({
  id: r.id,
  title: r.title,
  descriptionText: r.description_text,
  contentHash: r.content_hash,
});

/**
 * Open basic jobs of `titleIds` that still need the model enrichment, then full jobs whose content has no enrichment at this version (the backlog after an ENRICHMENT_VERSION bump), each freshest first: not in a
 * batch, with a posting text, and with no enrichment row for this content hash and version (a hit
 * there is upgraded by the ordinary pass at no cost), and inside the route's input limits (so a
 * posting the gateway would reject can never crowd out the rest). Selects only; the caller marks the jobs it
 * really sends, after the provider accepted the batch.
 */
export async function batchCandidates(
  tx: Tx,
  titleIds: readonly string[],
  enrichmentVersion: number,
  limit: number,
): Promise<BatchJob[]> {
  if (titleIds.length === 0 || limit < 1) return [];
  const res = await tx.execute<Row>(sql`
    SELECT j.id, j.title, j.description_text, j.content_hash FROM jobs j
     WHERE j.enrich_level IN ('basic', 'full') AND j.enrich_status = 'done' AND j.closed_at IS NULL
       AND j.enrich_batch_id IS NULL AND j.content_hash IS NOT NULL
       AND j.description_text IS NOT NULL AND btrim(j.description_text) <> ''
       AND length(j.description_text) <= 60000 AND btrim(j.title) <> ''
       AND j.title_id IN (SELECT jsonb_array_elements_text(${JSON.stringify(titleIds)}::jsonb)::uuid)
       AND NOT EXISTS (SELECT 1 FROM job_enrichments e
                        WHERE e.content_hash = j.content_hash
                          AND e.enrichment_version = ${enrichmentVersion})
     ORDER BY (j.enrich_level = 'basic') DESC, j.last_seen_at DESC NULLS LAST, j.id
     LIMIT ${Math.trunc(limit)}`);
  return res.rows.map(toJob);
}

/** Marks jobs as in flight in a batch. Returns the ids really marked (a job already marked is skipped). */
export async function markJobsInBatch(
  tx: Tx,
  jobIds: readonly string[],
  batchId: string,
): Promise<string[]> {
  if (jobIds.length === 0) return [];
  const res = await tx.execute<{ id: string }>(sql`
    UPDATE jobs SET enrich_batch_id = ${batchId}::uuid
     WHERE id IN (SELECT jsonb_array_elements_text(${JSON.stringify(jobIds)}::jsonb)::uuid)
       AND enrich_batch_id IS NULL
     RETURNING id`);
  return res.rows.map((r) => r.id);
}

/** The jobs marked with any of these batches. */
export async function loadBatchJobs(tx: Tx, batchIds: readonly string[]): Promise<BatchJob[]> {
  if (batchIds.length === 0) return [];
  const res = await tx.execute<Row>(sql`
    SELECT j.id, j.title, j.description_text, j.content_hash FROM jobs j
     WHERE j.enrich_batch_id IN (SELECT jsonb_array_elements_text(${JSON.stringify(batchIds)}::jsonb)::uuid)
       AND j.description_text IS NOT NULL AND j.content_hash IS NOT NULL
     ORDER BY j.id`);
  return res.rows.map(toJob);
}

/**
 * Clears the batch mark on these jobs. With `upgrade`, the open basic ones also go back to
 * `pending`, so the ordinary pass (which now finds every answer in the shared cache) makes them
 * full. Returns the ids put back to pending. A closed job is only unmarked.
 */
export async function releaseBatchJobs(
  tx: Tx,
  jobIds: readonly string[],
  opts: { readonly upgrade: boolean },
): Promise<string[]> {
  if (jobIds.length === 0) return [];
  const ids = JSON.stringify(jobIds);
  const res = await tx.execute<{ id: string }>(
    opts.upgrade
      ? sql`
    UPDATE jobs
       SET enrich_batch_id = NULL,
           enrich_status = CASE WHEN closed_at IS NULL
                                THEN 'pending' ELSE enrich_status END,
           enrich_attempts = CASE WHEN closed_at IS NULL
                                  THEN 0 ELSE enrich_attempts END,
           enrich_claimed_at = CASE WHEN closed_at IS NULL
                                    THEN NULL ELSE enrich_claimed_at END
     WHERE id IN (SELECT jsonb_array_elements_text(${ids}::jsonb)::uuid)
       AND enrich_batch_id IS NOT NULL
     RETURNING id, (enrich_status = 'pending') AS pending`
      : sql`
    UPDATE jobs SET enrich_batch_id = NULL
     WHERE id IN (SELECT jsonb_array_elements_text(${ids}::jsonb)::uuid)
       AND enrich_batch_id IS NOT NULL
     RETURNING id, false AS pending`,
  );
  return (res.rows as { id: string; pending: boolean }[]).filter((r) => r.pending).map((r) => r.id);
}

/**
 * Puts these open basic jobs back to `pending` so the ordinary pass upgrades them (their answers
 * are already in the shared cache). Returns the ids put back; a job that is not basic, is closed
 * or is marked in a batch is left alone.
 */
export async function markJobsPending(tx: Tx, jobIds: readonly string[]): Promise<string[]> {
  if (jobIds.length === 0) return [];
  const res = await tx.execute<{ id: string }>(sql`
    UPDATE jobs SET enrich_status = 'pending', enrich_attempts = 0, enrich_claimed_at = NULL
     WHERE id IN (SELECT jsonb_array_elements_text(${JSON.stringify(jobIds)}::jsonb)::uuid)
       AND enrich_status = 'done' AND closed_at IS NULL
       AND enrich_batch_id IS NULL
     RETURNING id`);
  return res.rows.map((r) => r.id);
}
