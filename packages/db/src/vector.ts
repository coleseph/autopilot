/**
 * Vector storage and recall (T-308, D-09). Job vectors are global and written by the discovery
 * worker; fact vectors belong to one user and are written and read inside that user's RLS
 * transaction. No function here calls a model: callers embed first, outside any transaction.
 *
 * Staleness: a job vector is current when its `content_hash` equals the job's own, so a changed
 * posting is re-embedded on the next pass. A fact vector is current when `embedding` is set;
 * whoever changes a fact's text must call `invalidateFactEmbedding` in the same transaction, and
 * `setFactEmbedding` refuses a vector computed from text that has changed since it was read.
 *
 * Recall uses the HNSW indexes with cosine distance. pgvector filters after the index scan (before
 * 0.8's iterative scans), so recall over-fetches and applies the open-job filter on the way out;
 * closed jobs lose their vectors at the start of each embed pass so the index stays mostly open.
 */
import { sql } from 'drizzle-orm';
import { jsonRows } from './json-rows.js';
import { chunks } from './batch.js';
import { boardVisibleTo, onUnconfirmedBoard } from './board-visibility.js';
import { notAutoFlagged } from './posting-auto-flag.js';
import { idArray, waitsForVector } from './processing-stages.js';
import type { Tx } from './tx.js';

export const EMBEDDING_DIMS = 1024;
/** Candidates the ANN scan returns per wanted row before the open-job filter. */
export const RECALL_OVERFETCH = 4;
export const DEFAULT_EF_SEARCH = 80;

export function toVectorLiteral(vector: readonly number[]): string {
  if (vector.length !== EMBEDDING_DIMS || vector.some((x) => !Number.isFinite(x))) {
    throw new Error(`a vector must have ${String(EMBEDDING_DIMS)} finite components`);
  }
  return `[${vector.join(',')}]`;
}

export interface JobToEmbed {
  readonly id: string;
  readonly title: string;
  readonly descriptionText: string;
  readonly contentHash: string;
}

/**
 * Deletes vectors of closed jobs (they cannot be applied to) and of jobs on a board nobody has
 * confirmed (T-894 D3: such a job has none, and loses the one it had when the board lost its
 * confirmation). Returns how many.
 */
export async function pruneClosedJobEmbeddings(tx: Tx): Promise<number> {
  const res = await tx.execute(sql`DELETE FROM job_embeddings e USING jobs j
    WHERE e.job_id = j.id AND (j.closed_at IS NOT NULL OR ${onUnconfirmedBoard('j')})`);
  return res.rowCount ?? 0;
}

/** A job at the provider is left alone for this long; a worker that died gives it back then. */
const EMBED_LEASE_SECONDS = 300;

const embedLeaseFree = (alias: string) => {
  const at = sql.raw(`${alias}.embed_claimed_at`);
  return sql`(${at} IS NULL OR ${at} < now() - make_interval(secs => ${EMBED_LEASE_SECONDS}))`;
};

/** Open jobs with no vector for `model` that matches their current text, with the text's length. */
export async function listJobsToEmbed(
  tx: Tx,
  model: string,
  limit: number,
): Promise<{ readonly id: string; readonly chars: number }[]> {
  const res = await tx.execute<{ id: string; chars: number }>(sql`
    WITH due AS MATERIALIZED (
      SELECT j.id, j.last_seen_at FROM jobs j
       WHERE ${waitsForVector('j', model)} AND ${embedLeaseFree('j')}
       ORDER BY j.last_seen_at DESC NULLS LAST, j.id LIMIT ${limit})
    SELECT due.id, length(j.title) + length(j.description_text) AS chars
      FROM due JOIN jobs j ON j.id = due.id
     ORDER BY due.last_seen_at DESC NULLS LAST, due.id`);
  return res.rows;
}

/**
 * T-824: leases those of `ids` that still need a vector and that no other worker holds, and returns
 * their text. The text goes to the provider outside any transaction, so the lease is a column.
 */
export async function claimJobsToEmbed(
  tx: Tx,
  model: string,
  ids: readonly string[],
): Promise<JobToEmbed[]> {
  const res = await tx.execute<{
    id: string;
    title: string;
    description_text: string;
    content_hash: string;
  }>(sql`
    UPDATE jobs SET embed_claimed_at = now()
     WHERE id IN (
       SELECT j.id FROM jobs j
        WHERE j.id = ANY(${idArray(ids)}) AND ${waitsForVector('j', model)}
          AND ${embedLeaseFree('j')} AND btrim(j.description_text) <> ''
        ORDER BY j.id FOR UPDATE SKIP LOCKED)
    RETURNING id, title, description_text, content_hash`);
  return res.rows.map((r) => ({
    id: r.id,
    title: r.title,
    descriptionText: r.description_text,
    contentHash: r.content_hash,
  }));
}

/** Ends the lease, whether the vector was stored or the provider did not take the text. */
export async function releaseEmbedClaims(tx: Tx, ids: readonly string[]): Promise<void> {
  await tx.execute(sql`UPDATE jobs SET embed_claimed_at = NULL WHERE id = ANY(${idArray(ids)})`);
}

export interface JobEmbeddingWrite {
  readonly jobId: string;
  readonly model: string;
  readonly vector: readonly number[];
  readonly contentHash: string;
}

/**
 * T-714 §5: one multi-row upsert per 100 embeddings. A 1,024-dim vector is about 10 KB of JSON, so
 * 100 keeps each statement near 1 MB instead of 5 MB.
 */
export const EMBEDDING_WRITE_CHUNK = 100;

export async function upsertJobEmbeddings(
  tx: Tx,
  rows: readonly JobEmbeddingWrite[],
): Promise<void> {
  const byKey = new Map<string, JobEmbeddingWrite>();
  for (const r of rows) {
    const key = `${r.jobId}\u0000${r.model}`;
    byKey.delete(key);
    byKey.set(key, r);
  }
  const all = [...byKey.values()].map((r) => ({
    job_id: r.jobId,
    model: r.model,
    vector: toVectorLiteral(r.vector),
    content_hash: r.contentHash,
  }));
  for (const chunk of chunks(all, EMBEDDING_WRITE_CHUNK)) {
    await tx.execute(sql`
      INSERT INTO job_embeddings (job_id, model, vector, content_hash)
      SELECT r.job_id, r.model, r.vector::vector, r.content_hash
        FROM jsonb_to_recordset(${jsonRows(chunk)}::jsonb)
             AS r(job_id uuid, model text, vector text, content_hash text)
      ON CONFLICT (job_id, model) DO UPDATE
        SET vector = EXCLUDED.vector, content_hash = EXCLUDED.content_hash`);
  }
}

export interface RecallHit {
  readonly jobId: string;
  /** Cosine similarity in [-1, 1]; higher is closer. */
  readonly similarity: number;
}

export interface RecallOptions {
  readonly model: string;
  readonly limit: number;
  /** T-894 D3, a second check only (the vectors are the first): the person the recall is for. */
  readonly userId: string;
  readonly efSearch?: number;
}

/**
 * The `limit` open jobs nearest to `query`. Restricting to a candidate set (hard-filter results)
 * is the caller's job through `restrictTo`; it is applied after the ANN scan, so pass a set that
 * is a sizeable share of open jobs or accept fewer rows.
 */
export async function recallJobs(
  tx: Tx,
  query: readonly number[],
  options: RecallOptions & { readonly restrictTo?: readonly string[] },
): Promise<RecallHit[]> {
  const q = toVectorLiteral(query);
  const fetch = Math.max(options.limit, options.limit * RECALL_OVERFETCH);
  await tx.execute(
    sql`SELECT set_config('hnsw.ef_search', ${String(Math.max(options.efSearch ?? DEFAULT_EF_SEARCH, fetch))}, true)`,
  );
  const restrict =
    options.restrictTo === undefined
      ? sql``
      : sql`AND c.job_id = ANY(${sql.raw('ARRAY[')}${sql.join(
          options.restrictTo.map((id) => sql`${id}::uuid`),
          sql`, `,
        )}${sql.raw(']')})`;
  const res = await tx.execute<{ job_id: string; distance: number }>(sql`
    WITH cand AS (
      SELECT job_id, vector <=> ${q}::vector AS distance
      FROM job_embeddings
      WHERE model = ${options.model}
      ORDER BY vector <=> ${q}::vector
      LIMIT ${fetch})
    SELECT c.job_id, c.distance
    FROM cand c JOIN jobs j ON j.id = c.job_id
    WHERE j.closed_at IS NULL AND j.enrich_level = 'full' AND ${notAutoFlagged('j')}
      AND ${boardVisibleTo('j', options.userId)} ${restrict}
    ORDER BY c.distance
    LIMIT ${options.limit}`);
  return res.rows.map((r) => ({ jobId: r.job_id, similarity: 1 - r.distance }));
}

export interface FactToEmbed {
  readonly id: string;
  readonly text: string;
  readonly tools: readonly string[];
  readonly textHash: string | null;
}

/** The user's facts that have no vector (RLS limits this to the calling user). */
export async function listFactsToEmbed(tx: Tx, limit: number): Promise<FactToEmbed[]> {
  const res = await tx.execute<{
    id: string;
    text: string;
    tools: string[] | null;
    text_hash: string | null;
  }>(sql`
    SELECT id, text, tools, text_hash FROM experience_facts
    WHERE embedding IS NULL AND never_use = false AND text IS NOT NULL AND btrim(text) <> ''
    ORDER BY created_at, id
    LIMIT ${limit}`);
  return res.rows.map((r) => ({
    id: r.id,
    text: r.text,
    tools: r.tools ?? [],
    textHash: r.text_hash,
  }));
}

/** Stores the vector only if the fact's text hash is still the one that was embedded. */
export async function setFactEmbedding(
  tx: Tx,
  factId: string,
  vector: readonly number[],
  textHash: string | null,
): Promise<boolean> {
  const res = await tx.execute(sql`
    UPDATE experience_facts SET embedding = ${toVectorLiteral(vector)}::vector
    WHERE id = ${factId} AND text_hash IS NOT DISTINCT FROM ${textHash}`);
  return (res.rowCount ?? 0) > 0;
}

/** Call in the same transaction as any edit to a fact's text, so it is embedded again. */
export async function invalidateFactEmbedding(tx: Tx, factId: string): Promise<void> {
  await tx.execute(sql`UPDATE experience_facts SET embedding = NULL WHERE id = ${factId}`);
}

export interface FactHit {
  readonly factId: string;
  readonly similarity: number;
}

/** The calling user's usable facts nearest to `query` (RLS scopes the table). */
export async function nearestFacts(
  tx: Tx,
  query: readonly number[],
  limit: number,
): Promise<FactHit[]> {
  const q = toVectorLiteral(query);
  const res = await tx.execute<{ id: string; distance: number }>(sql`
    SELECT id, embedding <=> ${q}::vector AS distance
    FROM experience_facts
    WHERE embedding IS NOT NULL AND never_use = false
    ORDER BY embedding <=> ${q}::vector
    LIMIT ${limit}`);
  return res.rows.map((r) => ({ factId: r.id, similarity: 1 - r.distance }));
}
