/**
 * T-824: what a stored job still has to go through before a person can find it, and how long the
 * oldest one has waited. The state is read from the job's own columns, never from a second queue:
 *
 *  1. `rules`: title, place, level, work type and pay, from fixed rules. Waiting while the job is
 *     `pending` and its rules were not run for its current content (`enriched_hash`).
 *  2. `roles`: duplicates, role and search row. Waiting while it has text and no fingerprint.
 *  3. `embed`: the vector. Waiting while no vector matches the current content.
 *  4. `model`: requirements and knockouts from the model, only for titles somebody targets. Waiting
 *     while `pending` with the rules already run (the rules step leaves it so).
 *
 * 1 to 3 never read the model budget. Run under system scope `discovery`.
 */
import { sql, type SQL } from 'drizzle-orm';
import { textArray } from './sql-arrays.js';
import type { Tx } from './tx.js';
import { onUnconfirmedBoard } from './board-visibility.js';

export const PROCESSING_STAGES = ['rules', 'roles', 'embed', 'model'] as const;
export type ProcessingStage = (typeof PROCESSING_STAGES)[number];

/** T-821 D2: how long the rules wait for a new posting's first detail. */
const DETAIL_ENRICH_WAIT_HOURS = 24;

const col = (alias: string, name: string): SQL => sql.raw(`${alias}.${name}`);

/** The predicate of `jobs_rules_waiting_idx`, word for word. */
const rulesNotRun = (a: string): SQL =>
  sql`(${col(a, 'enrich_status')} = 'pending' AND ${col(a, 'content_hash')} IS NOT NULL AND ${col(a, 'enriched_hash')} IS DISTINCT FROM ${col(a, 'content_hash')})`;

/** A new posting whose first detail is still being fetched, for at most a day (T-821 D2). */
const awaitsDetail = (a: string): SQL =>
  sql`EXISTS (SELECT 1 FROM posting_detail_queue q
              WHERE q.job_id = ${col(a, 'id')} AND q.state = 'waiting' AND q.reason = 'new'
                AND q.queued_at > now() - make_interval(hours => ${DETAIL_ENRICH_WAIT_HOURS}))`;

export const waitsForRules = (a: string): SQL =>
  sql`(${rulesNotRun(a)} AND ${col(a, 'closed_at')} IS NULL AND NOT ${awaitsDetail(a)})`;

/** The predicate of `jobs_roles_waiting_idx`, word for word. The places come from the rules step. */
export const waitsForRoles = (a: string): SQL =>
  sql`(${col(a, 'dedupe_fingerprint')} IS NULL AND ${col(a, 'normalized_title')} IS NOT NULL AND ${col(a, 'description_text')} IS NOT NULL AND NOT ${rulesNotRun(a)})`;

export const waitsForModel = (a: string): SQL =>
  sql`(${col(a, 'enrich_status')} = 'pending' AND ${col(a, 'closed_at')} IS NULL AND ${col(a, 'content_hash')} IS NOT NULL AND ${col(a, 'enriched_hash')} = ${col(a, 'content_hash')})`;

/**
 * A blank text is stored as null (`storedDescription`), so nothing here opens the text itself: that
 * would read every posting's full text back from disk. A job on an unconfirmed board gets no vector
 * (T-894 D3), so it never waits for one.
 */
export const waitsForVector = (a: string, model: string): SQL =>
  sql`(${col(a, 'closed_at')} IS NULL AND ${col(a, 'content_hash')} IS NOT NULL
       AND ${col(a, 'description_text')} IS NOT NULL
       AND NOT ${onUnconfirmedBoard(a)}
       AND NOT EXISTS (SELECT 1 FROM job_embeddings e
         WHERE e.job_id = ${col(a, 'id')} AND e.model = ${model} AND e.content_hash = ${col(a, 'content_hash')}))`;

/** Job ids as one bound parameter: a batch of 500 is one value to parse, not 500. */
export const idArray = (ids: readonly string[]): SQL => sql`${`{${ids.join(',')}}`}::uuid[]`;

const age = (alias: string): SQL =>
  sql`coalesce(extract(epoch FROM now() - min(coalesce(${col(alias, 'content_changed_at')}, ${col(alias, 'first_seen_at')}, ${col(alias, 'created_at')}))), 0)`;

/** Seconds the oldest waiting job of each stage has waited; 0 when none waits. */
export async function readStageLag(
  tx: Tx,
  embeddingModel: string,
): Promise<Readonly<Record<ProcessingStage, number>>> {
  const res = await tx.execute<Record<ProcessingStage, string | number>>(sql`
    SELECT (SELECT ${age('j')} FROM jobs j WHERE ${waitsForRules('j')}) AS rules,
           (SELECT ${age('j')} FROM jobs j WHERE ${waitsForRoles('j')}) AS roles,
           (SELECT ${age('j')} FROM jobs j WHERE ${waitsForVector('j', embeddingModel)}) AS embed,
           -- An upgrade puts a job back in line without changing it, so its last write counts.
           (SELECT coalesce(extract(epoch FROM now() - min(j.enriched_at)), 0)
              FROM jobs j WHERE ${waitsForModel('j')}) AS model`);
  const r = res.rows[0];
  const seconds = (v: string | number | undefined) => Math.max(0, Math.round(Number(v ?? 0)));
  return {
    rules: seconds(r?.rules),
    roles: seconds(r?.roles),
    embed: seconds(r?.embed),
    model: seconds(r?.model),
  };
}

export interface CompanyWork {
  readonly company: string;
  readonly jobIds: readonly string[];
}

/** Ids waiting for the rules, freshest first. Closes the books on closed jobs first. */
export async function listRulesWaiting(tx: Tx, limit: number): Promise<string[]> {
  await tx.execute(sql`UPDATE jobs SET enrich_status = 'skipped'
    WHERE enrich_status = 'pending' AND closed_at IS NOT NULL`);
  const res = await tx.execute<{ id: string }>(sql`
    SELECT j.id FROM jobs j WHERE ${waitsForRules('j')}
    ORDER BY j.last_seen_at DESC NULLS LAST, j.id LIMIT ${limit}`);
  return res.rows.map((r) => r.id);
}

/**
 * Ids waiting for their role, oldest first, grouped by company name: a job is only ever compared
 * with others of its company, so one worker takes a company at a time.
 */
export async function listRolesWaiting(tx: Tx, limit: number): Promise<CompanyWork[]> {
  const res = await tx.execute<{ id: string; company: string }>(sql`
    SELECT j.id, coalesce(c.name, '') AS company
      FROM jobs j LEFT JOIN companies c ON c.id = j.company_id
     WHERE ${waitsForRoles('j')}
     ORDER BY j.first_seen_at, j.id LIMIT ${limit}`);
  const by = new Map<string, string[]>();
  for (const r of res.rows) {
    const list = by.get(r.company);
    if (list === undefined) by.set(r.company, [r.id]);
    else list.push(r.id);
  }
  return [...by].map(([company, jobIds]) => ({ company, jobIds }));
}

/**
 * Takes the transaction-long lock on each key that is free and returns those keys. Two workers can
 * then never look for duplicates in the same company at once: each would miss what the other is
 * about to write.
 */
export async function tryCompanyLocks(tx: Tx, keys: readonly string[]): Promise<Set<string>> {
  if (keys.length === 0) return new Set();
  const res = await tx.execute<{ k: string }>(sql`
    SELECT k FROM unnest(${textArray([...new Set(keys)].sort())}) AS k
    WHERE pg_try_advisory_xact_lock(hashtextextended(k, 824))`);
  return new Set(res.rows.map((r) => r.k));
}
