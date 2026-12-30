/**
 * Enrichment repository (T-306 section 4.2): claim pending jobs, the shared job_enrichments cache,
 * and the write that materializes one job's normalized columns, locations, requirements and
 * knockouts. Call inside withSystemTx(scope 'discovery'); never call a model inside the transaction.
 */
import { sql } from 'drizzle-orm';
import { int4OrNull, PAY_MAX, PAY_MIN } from './pay.js';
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
  readonly descriptionText: string | null;
  readonly contentHash: string;
  readonly version: number;
  readonly enrichedHash: string | null;
  readonly attempts: number;
}

type PendingRow = {
  id: string;
  title: string;
  location: string | null;
  remote_type: 'onsite' | 'hybrid' | 'remote' | null;
  comp_min: number | null;
  comp_max: number | null;
  comp_currency: string | null;
  description_text: string | null;
  content_hash: string;
  version: number;
  enriched_hash: string | null;
  enrich_attempts: number;
};

/** A claimed job is invisible to other workers for this long; a crashed worker's jobs come back. */
export const CLAIM_LEASE_SECONDS = 600;

/** `true` for every job, or membership in `ids` (profile upgrades claim exactly the jobs they marked). */
function onlyIds(ids: readonly string[] | undefined) {
  return ids === undefined
    ? sql`true`
    : sql`id IN (SELECT jsonb_array_elements_text(${JSON.stringify(ids)}::jsonb)::uuid)`;
}

/** T-821 D2: how long enrichment waits for a new posting's first detail. */
export const DETAIL_ENRICH_WAIT_HOURS = 24;

/**
 * Marks closed jobs `skipped`, then claims up to `limit` pending jobs (fresh first). Claiming
 * counts an attempt and leases the job to this worker, so a second worker never takes the same job
 * while it is being enriched; jobs past MAX_ENRICH_ATTEMPTS are marked `failed` instead.
 */
export async function claimPendingJobs(
  tx: Tx,
  limit: number,
  only?: readonly string[],
): Promise<PendingJob[]> {
  await tx.execute(sql`UPDATE jobs SET enrich_status = 'skipped'
    WHERE enrich_status = 'pending' AND closed_at IS NOT NULL`);
  await tx.execute(sql`UPDATE jobs SET enrich_status = 'failed'
    WHERE enrich_status = 'pending' AND enrich_attempts >= ${MAX_ENRICH_ATTEMPTS}`);
  const res = await tx.execute<PendingRow>(sql`
    UPDATE jobs SET enrich_attempts = enrich_attempts + 1, enrich_claimed_at = now()
    WHERE id IN (
      SELECT id FROM jobs
      WHERE enrich_status = 'pending' AND closed_at IS NULL AND content_hash IS NOT NULL
        AND (${onlyIds(only)})
        AND (enrich_claimed_at IS NULL
             OR enrich_claimed_at < now() - make_interval(secs => ${CLAIM_LEASE_SECONDS}))
        -- T-821 D2: a new posting waits for its first detail, at most a day from when it was queued.
        AND NOT EXISTS (SELECT 1 FROM posting_detail_queue q
                         WHERE q.job_id = jobs.id AND q.state = 'waiting' AND q.reason = 'new'
                           AND q.queued_at > now() - make_interval(hours => ${DETAIL_ENRICH_WAIT_HOURS}))
      ORDER BY last_seen_at DESC NULLS LAST
      LIMIT ${limit}
      FOR UPDATE SKIP LOCKED)
    RETURNING id, title, location, remote_type,
              -- T-821: pay an earlier enrichment read out of the text is not pay the posting
              -- stated. It is not handed back, so the text is read again and keeps its mark.
              CASE WHEN comp_source = 'text' THEN NULL ELSE ${PAY_MIN} END AS comp_min,
              CASE WHEN comp_source = 'text' THEN NULL ELSE ${PAY_MAX} END AS comp_max,
              CASE WHEN comp_source = 'text' THEN NULL ELSE comp_currency END AS comp_currency,
              description_text, content_hash, version, enriched_hash, enrich_attempts`);
  return res.rows.map((r) => ({
    id: r.id,
    title: r.title,
    location: r.location,
    remoteType: r.remote_type,
    compMin: r.comp_min,
    compMax: r.comp_max,
    compCurrency: r.comp_currency,
    descriptionText: r.description_text,
    contentHash: r.content_hash,
    version: r.version,
    enrichedHash: r.enriched_hash,
    attempts: r.enrich_attempts,
  }));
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
    VALUES (${e.contentHash}, ${e.enrichmentVersion}, ${JSON.stringify(e.requirements)}::jsonb,
            ${JSON.stringify(e.knockouts)}::jsonb, ${e.modelSeniority},
            ${JSON.stringify(e.promptVersions)}::jsonb, ${e.costUsdMicros})
    ON CONFLICT (content_hash, enrichment_version) DO NOTHING`);
  return (await getEnrichment(tx, e.contentHash, e.enrichmentVersion)) ?? e;
}

export interface JobLocationRow {
  readonly raw: string;
  readonly city: string | null;
  readonly region: string | null;
  readonly country: string | null;
  readonly geoPlaceId: string | null;
  readonly lat: number | null;
  readonly lon: number | null;
  readonly kind: 'onsite' | 'hybrid' | 'remote';
}

export interface EnrichedJobWrite {
  readonly jobId: string;
  /** The content hash the enrichment was derived from; the write is a no-op if the job moved on. */
  readonly contentHash: string;
  readonly titleId: string | null;
  readonly titleMatchScore: number | null;
  readonly seniority: string | null;
  readonly senioritySource: 'title' | 'model' | 'none';
  readonly remoteType: 'onsite' | 'hybrid' | 'remote' | null;
  readonly comp: {
    readonly min: number;
    readonly max: number;
    readonly currency: string;
    readonly period: 'year' | 'month' | 'hour';
    readonly source: 'ats' | 'text';
  } | null;
  readonly locations: readonly JobLocationRow[];
  /** 'basic' writes the deterministic columns only and clears model output; 'full' needs `enrichment`. */
  readonly level: 'basic' | 'full';
  /** Null for a basic write (no model work was done for this job). */
  readonly enrichment: EnrichmentRow | null;
  readonly route: { readonly requirements: string; readonly knockouts: string };
}

async function replaceLocations(tx: Tx, w: EnrichedJobWrite): Promise<void> {
  await tx.execute(sql`DELETE FROM job_locations WHERE job_id = ${w.jobId}`);
  if (w.locations.length > 0) {
    await tx.execute(sql`
      INSERT INTO job_locations (job_id, raw, city, region, country, geo_place_id, lat, lon, kind)
      SELECT ${w.jobId}::uuid, raw, city, region, country, geo_place_id, lat, lon, kind
        FROM jsonb_to_recordset(${JSON.stringify(
          w.locations.map((l) => ({
            raw: l.raw,
            city: l.city,
            region: l.region,
            country: l.country,
            geo_place_id: l.geoPlaceId,
            lat: l.lat,
            lon: l.lon,
            kind: l.kind,
          })),
        )}::jsonb) AS x(raw text, city text, region text, country text, geo_place_id uuid,
                        lat double precision, lon double precision, kind text)`);
  }
}

async function replaceModelRows(
  tx: Tx,
  w: EnrichedJobWrite,
  enrichedHash: string | null,
): Promise<void> {
  // Replace the model rows when the content moved on, or whenever a model enrichment is written:
  // a job put back to pending (an upgrade, or a re-enrichment after an ENRICHMENT_VERSION bump)
  // must end with the rows of the enrichment it was given, not the ones it had.
  const enrichment = w.enrichment;
  if (enrichedHash !== w.contentHash || enrichment !== null) {
    await tx.execute(sql`DELETE FROM job_requirements WHERE job_id = ${w.jobId}`);
    await tx.execute(sql`DELETE FROM job_knockouts WHERE job_id = ${w.jobId}`);
    if (enrichment !== null && enrichment.requirements.length > 0) {
      await tx.execute(sql`
        INSERT INTO job_requirements (job_id, kind, text, importance, route, prompt_version,
                                      required, years, content_hash)
        SELECT ${w.jobId}::uuid, kind, text, CASE WHEN required THEN 1 ELSE 0.5 END,
               ${w.route.requirements}, ${enrichment.promptVersions[w.route.requirements] ?? null},
               required, years, ${w.contentHash}
          FROM jsonb_to_recordset(${JSON.stringify(enrichment.requirements)}::jsonb)
               AS x(kind text, text text, required boolean, years integer)`);
    }
    if (enrichment !== null && enrichment.knockouts.length > 0) {
      await tx.execute(sql`
        INSERT INTO job_knockouts (job_id, kind, text, confidence, quote_start, quote_end,
                                   detail, content_hash)
        SELECT ${w.jobId}::uuid, kind, quote, CASE WHEN source = 'detector' THEN 1 ELSE 0.8 END,
               "quoteStart", "quoteEnd", detail, ${w.contentHash}
          FROM jsonb_to_recordset(${JSON.stringify(enrichment.knockouts)}::jsonb)
               AS x(kind text, quote text, detail text, required boolean, source text,
                    "quoteStart" integer, "quoteEnd" integer)
         WHERE required`);
    }
  }
}

/**
 * Writes one job's normalized columns, replaces its locations, and (when the enrichment is not
 * the one already applied) replaces its requirements and knockouts. One transaction, so readers
 * see either the old or the new set. Returns false when the job's content changed meanwhile: it
 * stays pending for the next pass.
 */
export async function applyEnrichment(tx: Tx, w: EnrichedJobWrite): Promise<boolean> {
  if (w.level === 'full' && w.enrichment === null)
    throw new Error('a full enrichment write needs the model enrichment');
  const cur = await tx.execute<{
    content_hash: string;
    enriched_hash: string | null;
    enrich_level: string;
  }>(sql`
    SELECT content_hash, enriched_hash, enrich_level FROM jobs WHERE id = ${w.jobId} FOR UPDATE`);
  const job = cur.rows[0];
  if (job === undefined || job.content_hash !== w.contentHash) return false;

  await tx.execute(sql`
    UPDATE jobs SET
      title_id = ${w.titleId}, title_match_score = ${w.titleMatchScore},
      seniority = ${w.seniority}, seniority_source = ${w.senioritySource},
      remote_type = ${w.remoteType},
      comp_min = ${int4OrNull(w.comp?.min)}, comp_max = ${int4OrNull(w.comp?.max)},
      pay_min = ${w.comp?.min ?? null}, pay_max = ${w.comp?.max ?? null},
      comp_currency = ${w.comp?.currency ?? null}, comp_period = ${w.comp?.period ?? null},
      comp_source = ${w.comp?.source ?? null},
      enrich_status = 'done', enrich_level = ${w.level}, enriched_hash = ${w.contentHash}, enriched_at = now(),
      enrich_claimed_at = NULL, content_changed_at = now()
    WHERE id = ${w.jobId}`);

  await replaceLocations(tx, w);

  await replaceModelRows(tx, w, job.enriched_hash);
  return true;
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
): Promise<string[]> {
  if (titleIds.length === 0 || cap < 1) return [];
  const res = await tx.execute<{ id: string }>(sql`
    UPDATE jobs SET enrich_status = 'pending', enrich_attempts = 0, enrich_claimed_at = NULL
    WHERE id IN (
      SELECT id FROM jobs
      WHERE enrich_level = 'basic' AND enrich_status = 'done' AND closed_at IS NULL
        AND content_hash IS NOT NULL
        AND title_id IN (SELECT jsonb_array_elements_text(${JSON.stringify(titleIds)}::jsonb)::uuid)
      ORDER BY last_seen_at DESC NULLS LAST, id
      LIMIT ${Math.trunc(cap)}
      FOR UPDATE SKIP LOCKED)
    RETURNING id`);
  return res.rows.map((r) => r.id);
}

export interface EnrichBacklog {
  /** Open jobs waiting for their first enrichment pass. */
  readonly pending: number;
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
    basic_in_demand: string;
    done: string;
    full: string;
  }>(sql`
    SELECT count(*) FILTER (WHERE enrich_status = 'pending') AS pending,
           count(*) FILTER (WHERE enrich_status = 'done' AND enrich_level = 'basic'
             AND title_id IN (SELECT jsonb_array_elements_text(${JSON.stringify(demandTitleIds)}::jsonb)::uuid))
             AS basic_in_demand,
           count(*) FILTER (WHERE enrich_status = 'done') AS done,
           count(*) FILTER (WHERE enrich_status = 'done' AND enrich_level = 'full') AS full
      FROM jobs WHERE closed_at IS NULL`);
  const r = res.rows[0];
  return {
    pending: count(r?.pending),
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
