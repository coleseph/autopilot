/**
 * Enrichment repository (T-306 section 4.2, T-824): claim pending jobs and the shared
 * job_enrichments cache. The writes are in enrichment-write.ts. Call inside withSystemTx(scope 'discovery'); never call a model inside the transaction.
 */
import { sql } from 'drizzle-orm';
import { jsonRows } from './json-rows.js';
import { PAY_MAX, PAY_MIN } from './pay.js';
import { boardVisibleTo, onUnconfirmedBoard } from './board-visibility.js';
import { idArray, waitsForModel, waitsForRules } from './processing-stages.js';
import { textArray } from './sql-arrays.js';
import type { Tx } from './tx.js';

export const MAX_ENRICH_ATTEMPTS = 5;

export interface PendingJob {
  readonly id: string;
  readonly title: string;
  readonly location: string | null;
  readonly remoteType: 'onsite' | 'hybrid' | 'remote' | null;
  readonly compMin: number | null;
  readonly compMax: number | null;
  readonly compCurrency: string | null;
  /** T-830: how the stated pay was written, and the figures as written (not a year). */
  readonly compPeriod: 'year' | 'month' | 'hour' | null;
  readonly payOrigMin: number | null;
  readonly payOrigMax: number | null;
  readonly descriptionText: string | null;
  readonly contentHash: string;
  readonly version: number;
  readonly enrichedHash: string | null;
  readonly attempts: number;
  /**
   * T-968: an employer wrote this job in the app. Its pay, work type and places were typed into
   * their own fields, so they are kept and never read out of the text. Null for a crawled job.
   */
  readonly stated: { readonly period: 'year' | 'month' | 'hour' } | null;
  /** T-894 D3: the job is on a board nobody confirmed; a regular pass writes it basic. */
  readonly onUnconfirmedBoard: boolean;
}

type PendingRow = {
  id: string;
  title: string;
  location: string | null;
  remote_type: 'onsite' | 'hybrid' | 'remote' | null;
  comp_min: number | null;
  comp_max: number | null;
  comp_currency: string | null;
  comp_period: 'year' | 'month' | 'hour' | null;
  pay_orig_min: number | null;
  pay_orig_max: number | null;
  description_text: string | null;
  content_hash: string;
  version: number;
  enriched_hash: string | null;
  enrich_attempts: number;
  unconfirmed: boolean;
  stated_period: 'year' | 'month' | 'hour' | null;
};

/** A claimed job is invisible to other workers for this long; a crashed worker's jobs come back. */
export const CLAIM_LEASE_SECONDS = 600;

const PENDING_COLUMNS = sql`id, title, location, remote_type,
  -- T-821: pay an earlier enrichment read out of the text is not pay the posting
  -- stated. It is not handed back, so the text is read again and keeps its mark.
  CASE WHEN comp_source = 'text' THEN NULL ELSE ${PAY_MIN} END AS comp_min,
  CASE WHEN comp_source = 'text' THEN NULL ELSE ${PAY_MAX} END AS comp_max,
  CASE WHEN comp_source = 'text' THEN NULL ELSE comp_currency END AS comp_currency,
  CASE WHEN comp_source = 'text' THEN NULL ELSE comp_period END AS comp_period,
  CASE WHEN comp_source = 'text' THEN NULL ELSE pay_orig_min::float8 END AS pay_orig_min,
  CASE WHEN comp_source = 'text' THEN NULL ELSE pay_orig_max::float8 END AS pay_orig_max,
  description_text, content_hash, version, enriched_hash, enrich_attempts,
  ${onUnconfirmedBoard('jobs')} AS unconfirmed,
  CASE WHEN source_tier = 'employer_posted' THEN comp_period END AS stated_period`;

const toPending = (r: PendingRow): PendingJob => ({
  id: r.id,
  title: r.title,
  location: r.location,
  remoteType: r.remote_type,
  compMin: r.comp_min,
  compMax: r.comp_max,
  compCurrency: r.comp_currency,
  compPeriod: r.comp_period,
  payOrigMin: r.pay_orig_min,
  payOrigMax: r.pay_orig_max,
  descriptionText: r.description_text,
  contentHash: r.content_hash,
  version: r.version,
  enrichedHash: r.enriched_hash,
  attempts: r.enrich_attempts,
  onUnconfirmedBoard: r.unconfirmed,
  stated: r.stated_period === null ? null : { period: r.stated_period },
});

/**
 * T-824: locks those of `ids` that still wait for the rules, for the length of the transaction. A
 * job another worker holds, or has already done, is left out: the row lock is the fence, so a
 * worker that dies gives its jobs back at once and none is ever done twice.
 */
export async function lockForRules(tx: Tx, ids: readonly string[]): Promise<PendingJob[]> {
  const res = await tx.execute<PendingRow>(sql`
    SELECT ${PENDING_COLUMNS} FROM jobs
     WHERE id = ANY(${idArray(ids)}) AND ${waitsForRules('jobs')}
     ORDER BY id FOR UPDATE SKIP LOCKED`);
  return res.rows.map(toPending);
}

/** Counts a failed rules run against the job; after MAX_ENRICH_ATTEMPTS it leaves the queue. */
export async function countRulesFailure(tx: Tx, jobId: string): Promise<void> {
  await tx.execute(sql`
    UPDATE jobs SET enrich_attempts = enrich_attempts + 1,
           enrich_status = CASE WHEN enrich_attempts + 1 >= ${MAX_ENRICH_ATTEMPTS}
                                THEN 'failed' ELSE enrich_status END
     WHERE id = ${jobId} AND enrich_status = 'pending'`);
}

/**
 * Claims up to `limit` jobs that wait for the model (fresh first): the rules step ran and left them
 * `pending` because somebody targets their title, or an upgrade or a batch put them back. Claiming
 * counts an attempt and leases the job to this worker, so a second worker never takes the same job
 * while it is being enriched; jobs past MAX_ENRICH_ATTEMPTS are marked `failed` instead and keep
 * their rule-based fields. Closed jobs are marked `skipped`.
 */
export async function claimForModel(
  tx: Tx,
  limit: number,
  only?: readonly string[],
): Promise<PendingJob[]> {
  await tx.execute(sql`UPDATE jobs SET enrich_status = 'skipped'
    WHERE enrich_status = 'pending' AND closed_at IS NOT NULL`);
  await tx.execute(sql`UPDATE jobs SET enrich_status = 'failed'
    WHERE enrich_status = 'pending' AND enrich_attempts >= ${MAX_ENRICH_ATTEMPTS}`);
  const mine = only === undefined ? sql`true` : sql`j.id = ANY(${idArray(only)})`;
  const res = await tx.execute<PendingRow>(sql`
    UPDATE jobs SET enrich_attempts = enrich_attempts + 1, enrich_claimed_at = now()
    WHERE id IN (
      SELECT j.id FROM jobs j
      WHERE ${waitsForModel('j')} AND ${mine}
        AND (j.enrich_claimed_at IS NULL
             OR j.enrich_claimed_at < now() - make_interval(secs => ${CLAIM_LEASE_SECONDS}))
      ORDER BY j.last_seen_at DESC NULLS LAST
      LIMIT ${limit}
      FOR UPDATE SKIP LOCKED)
    RETURNING ${PENDING_COLUMNS}`);
  return res.rows.map(toPending);
}

/**
 * Releases the lease on jobs a pass could not finish. `refund` also gives back the attempt the
 * claim counted: use it when the job was not at fault (a spent budget stopped the pass).
 */
export async function releaseClaims(
  tx: Tx,
  jobIds: readonly string[],
  options: { readonly refund: boolean },
): Promise<void> {
  if (jobIds.length === 0) return;
  await tx.execute(sql`
    UPDATE jobs SET enrich_claimed_at = NULL,
           enrich_attempts = CASE WHEN ${options.refund} THEN greatest(enrich_attempts - 1, 0)
                                  ELSE enrich_attempts END
    WHERE id IN (SELECT jsonb_array_elements_text(${JSON.stringify(jobIds)}::jsonb)::uuid)
      AND enrich_status = 'pending'`);
}

export interface StoredKnockout {
  readonly kind: string;
  readonly quote: string;
  readonly detail: string | null;
  readonly required: boolean;
  readonly quoteStart: number;
  readonly quoteEnd: number;
  readonly source: 'model' | 'detector';
}
export interface StoredRequirement {
  readonly text: string;
  readonly kind: string;
  readonly required: boolean;
  readonly years: number | null;
}

export interface EnrichmentRow {
  readonly contentHash: string;
  readonly enrichmentVersion: number;
  readonly requirements: readonly StoredRequirement[];
  readonly knockouts: readonly StoredKnockout[];
  readonly modelSeniority: string | null;
  readonly promptVersions: Readonly<Record<string, string>>;
  readonly costUsdMicros: number;
}

type EnrichmentDbRow = {
  content_hash: string;
  enrichment_version: number;
  requirements: StoredRequirement[];
  knockouts: StoredKnockout[];
  model_seniority: string | null;
  prompt_versions: Record<string, string>;
  cost_usd_micros: number;
};

const toRow = (r: EnrichmentDbRow): EnrichmentRow => ({
  contentHash: r.content_hash,
  enrichmentVersion: r.enrichment_version,
  requirements: r.requirements,
  knockouts: r.knockouts,
  modelSeniority: r.model_seniority,
  promptVersions: r.prompt_versions,
  costUsdMicros: r.cost_usd_micros,
});

export async function getEnrichment(
  tx: Tx,
  contentHash: string,
  version: number,
): Promise<EnrichmentRow | null> {
  const res = await tx.execute<EnrichmentDbRow>(sql`
    SELECT content_hash, enrichment_version, requirements, knockouts, model_seniority,
           prompt_versions, cost_usd_micros
      FROM job_enrichments
     WHERE content_hash = ${contentHash} AND enrichment_version = ${version}`);
  const row = res.rows[0];
  return row === undefined ? null : toRow(row);
}

/** T-714 §5: the cached enrichments for many content hashes in one statement (`= ANY`). */
export async function getEnrichments(
  tx: Tx,
  contentHashes: readonly string[],
  version: number,
): Promise<Map<string, EnrichmentRow>> {
  const hashes = [...new Set(contentHashes)];
  if (hashes.length === 0) return new Map();
  const res = await tx.execute<EnrichmentDbRow>(sql`
    SELECT content_hash, enrichment_version, requirements, knockouts, model_seniority,
           prompt_versions, cost_usd_micros
      FROM job_enrichments
     WHERE content_hash = ANY(${textArray(hashes)}) AND enrichment_version = ${version}`);
  return new Map(res.rows.map((r) => [r.content_hash, toRow(r)]));
}

/** Stores the shared enrichment; two workers racing on one hash both succeed and one row wins. */
export async function insertEnrichment(tx: Tx, e: EnrichmentRow): Promise<EnrichmentRow> {
  await tx.execute(sql`
    INSERT INTO job_enrichments (content_hash, enrichment_version, requirements, knockouts,
                                 model_seniority, prompt_versions, cost_usd_micros)
    VALUES (${e.contentHash}, ${e.enrichmentVersion}, ${jsonRows(e.requirements)}::jsonb,
            ${jsonRows(e.knockouts)}::jsonb, ${e.modelSeniority},
            ${JSON.stringify(e.promptVersions)}::jsonb, ${e.costUsdMicros})
    ON CONFLICT (content_hash, enrichment_version) DO NOTHING`);
  return (await getEnrichment(tx, e.contentHash, e.enrichmentVersion)) ?? e;
}

/**
 * The distinct title ids that active profiles target (T-713 section 4.1), for scope `discovery`.
 * Served by the app_enrich_active_titles() SECURITY DEFINER function (migration 0053): title ids
 * only, no user or profile, and the worker has no policy on profile_titles or users.
 */
export async function activeDemandTitleIds(tx: Tx): Promise<string[]> {
  const res = await tx.execute<{ title_id: string }>(
    sql`SELECT title_id FROM app_enrich_active_titles()`,
  );
  return res.rows.map((r) => r.title_id);
}

/** Basic jobs one profile upgrade may take through the synchronous path per refresh (design 4.3). */
export const UPGRADE_SYNC_CAP = 40;

/**
 * Puts up to `cap` open basic jobs of `titleIds` (freshest first) back to `pending` so the next
 * enrichment pass upgrades them, and returns their ids. The jobs keep their basic columns and stay
 * out of match results until the pass makes them `full`.
 */
export async function markBasicForUpgrade(
  tx: Tx,
  titleIds: readonly string[],
  cap: number,
  userId: string,
): Promise<string[]> {
  if (titleIds.length === 0 || cap < 1) return [];
  const res = await tx.execute<{ id: string }>(sql`
    UPDATE jobs SET enrich_status = 'pending', enrich_attempts = 0, enrich_claimed_at = NULL
    WHERE id IN (
      SELECT j.id FROM jobs j
      WHERE j.enrich_level = 'basic' AND j.enrich_status = 'done' AND j.closed_at IS NULL
        AND j.content_hash IS NOT NULL AND ${boardVisibleTo('j', userId)}
        AND j.title_id IN (SELECT jsonb_array_elements_text(${JSON.stringify(titleIds)}::jsonb)::uuid)
      ORDER BY j.last_seen_at DESC NULLS LAST, j.id
      LIMIT ${Math.trunc(cap)}
      FOR UPDATE OF j SKIP LOCKED)
    RETURNING id`);
  return res.rows.map((r) => r.id);
}

export interface EnrichBacklog {
  /** Open jobs waiting for the rules or for the model. */
  readonly pending: number;
  /** T-824: those of `pending` whose rules ran and which wait for the model, so all in demand. */
  readonly pendingModel: number;
  /** Open basic jobs whose title an active profile targets (waiting for the model). */
  readonly basicInDemand: number;
  /** Open jobs written at either level, and the full ones among them (the demand share). */
  readonly done: number;
  readonly full: number;
}

const count = (v: unknown): number => Math.max(0, Number(v ?? 0));

/** Counts for the backlog metric and the spend forecast (design section 6). Titles are ids only. */
export async function enrichBacklog(
  tx: Tx,
  demandTitleIds: readonly string[],
): Promise<EnrichBacklog> {
  const res = await tx.execute<{
    pending: string;
    pending_model: string;
    basic_in_demand: string;
    done: string;
    full: string;
  }>(sql`
    SELECT count(*) FILTER (WHERE enrich_status = 'pending') AS pending,
           count(*) FILTER (WHERE ${waitsForModel('jobs')}) AS pending_model,
           count(*) FILTER (WHERE enrich_status = 'done' AND enrich_level = 'basic'
             AND title_id IN (SELECT jsonb_array_elements_text(${JSON.stringify(demandTitleIds)}::jsonb)::uuid))
             AS basic_in_demand,
           count(*) FILTER (WHERE enrich_status = 'done') AS done,
           count(*) FILTER (WHERE enrich_status = 'done' AND enrich_level = 'full') AS full
      FROM jobs WHERE closed_at IS NULL`);
  const r = res.rows[0];
  return {
    pending: count(r?.pending),
    pendingModel: count(r?.pending_model),
    basicInDemand: count(r?.basic_in_demand),
    done: count(r?.done),
    full: count(r?.full),
  };
}

/** Mean model cost of one enrichment written in the last `days` days, or null when none cost anything. */
export async function meanEnrichmentCostMicros(tx: Tx, days: number): Promise<number | null> {
  const d = Math.min(Math.max(Math.trunc(days), 1), 90);
  const res = await tx.execute<{ mean: string | null }>(sql`
    SELECT avg(cost_usd_micros) AS mean FROM job_enrichments
     WHERE cost_usd_micros > 0 AND created_at > now() - make_interval(days => ${d})`);
  const m = res.rows[0]?.mean;
  return m === null || m === undefined ? null : Math.ceil(Number(m));
}
