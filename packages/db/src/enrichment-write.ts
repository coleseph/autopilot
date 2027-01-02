/**
 * The one writer of a job's normalized columns, locations, requirements and knockouts (T-306 section
 * 4.2). T-824: a whole batch is a fixed number of statements, so the rules step keeps up with an
 * import. Call inside withSystemTx(scope 'discovery').
 */
import { sql } from 'drizzle-orm';
import { jsonRows } from './json-rows.js';
import type { EnrichmentRow } from './enrichment.js';
import { int4OrNull } from './pay.js';
import { idArray } from './processing-stages.js';
import type { Tx } from './tx.js';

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
    readonly source: 'ats' | 'text' | 'employer';
    /** T-830: the figures as written, for an hourly or monthly posting. */
    readonly original: { readonly min: number; readonly max: number } | null;
  } | null;
  /** `kept` leaves the stored places: an employer picked them from the gazetteer (T-968). */
  readonly locations: readonly JobLocationRow[] | 'kept';
  /** 'basic' writes the deterministic columns only and clears model output; 'full' needs `enrichment`. */
  readonly level: 'basic' | 'full';
  /** Null for a basic write (no model work was done for this job). */
  readonly enrichment: EnrichmentRow | null;
  readonly route: { readonly requirements: string; readonly knockouts: string };
  /** T-824, rules step only: leave the job in line for the model, because its title is in demand. */
  readonly awaitsModel?: boolean;
  /**
   * T-854, rules step only: the early-career kind the rules read from the posting (null kind when it
   * says none). Absent leaves the stored value, so the model step never overwrites it.
   */
  readonly earlyCareer?: {
    readonly kind: 'internship' | 'co_op' | 'graduate_program' | 'entry_level' | null;
    readonly askedTooMuch: boolean;
  };
}

const json = (rows: readonly unknown[]) => sql`${jsonRows(rows)}::jsonb`;

async function replaceLocations(tx: Tx, all: readonly EnrichedJobWrite[]): Promise<void> {
  const writes = all.flatMap(({ jobId, locations }) =>
    locations === 'kept' ? [] : [{ jobId, locations }],
  );
  if (writes.length === 0) return;
  await tx.execute(
    sql`DELETE FROM job_locations WHERE job_id = ANY(${idArray(writes.map((w) => w.jobId))})`,
  );
  const rows = writes.flatMap((w) =>
    w.locations.map((l) => ({
      job_id: w.jobId,
      raw: l.raw,
      city: l.city,
      region: l.region,
      country: l.country,
      geo_place_id: l.geoPlaceId,
      lat: l.lat,
      lon: l.lon,
      kind: l.kind,
    })),
  );
  if (rows.length === 0) return;
  await tx.execute(sql`
    INSERT INTO job_locations (job_id, raw, city, region, country, geo_place_id, lat, lon, kind)
    SELECT job_id, raw, city, region, country, geo_place_id, lat, lon, kind
      FROM jsonb_to_recordset(${json(rows)}) AS x(
        job_id uuid, raw text, city text, region text, country text, geo_place_id uuid,
        lat double precision, lon double precision, kind text)`);
}

/**
 * Replaces the model rows of these jobs: when the content moved on, or whenever a model enrichment
 * is written. A job put back in line (an upgrade, or a re-enrichment after an ENRICHMENT_VERSION
 * bump) must end with the rows of the enrichment it was given, not the ones it had.
 */
async function replaceModelRows(tx: Tx, writes: readonly EnrichedJobWrite[]): Promise<void> {
  if (writes.length === 0) return;
  const ids = idArray(writes.map((w) => w.jobId));
  await tx.execute(sql`DELETE FROM job_requirements WHERE job_id = ANY(${ids})`);
  await tx.execute(sql`DELETE FROM job_knockouts WHERE job_id = ANY(${ids})`);
  const requirements = writes.flatMap((w) =>
    (w.enrichment?.requirements ?? []).map((r) => ({
      job_id: w.jobId,
      kind: r.kind,
      text: r.text,
      required: r.required,
      years: r.years,
      route: w.route.requirements,
      prompt_version: w.enrichment?.promptVersions[w.route.requirements] ?? null,
      content_hash: w.contentHash,
    })),
  );
  if (requirements.length > 0)
    await tx.execute(sql`
      INSERT INTO job_requirements (job_id, kind, text, importance, route, prompt_version,
                                    required, years, content_hash)
      SELECT job_id, kind, text, CASE WHEN required THEN 1 ELSE 0.5 END, route, prompt_version,
             required, years, content_hash
        FROM jsonb_to_recordset(${json(requirements)}) AS x(
          job_id uuid, kind text, text text, required boolean, years integer, route text,
          prompt_version text, content_hash text)`);
  const knockouts = writes.flatMap((w) =>
    (w.enrichment?.knockouts ?? [])
      .filter((k) => k.required)
      .map((k) => ({
        job_id: w.jobId,
        kind: k.kind,
        quote: k.quote,
        source: k.source,
        quote_start: k.quoteStart,
        quote_end: k.quoteEnd,
        detail: k.detail,
        content_hash: w.contentHash,
      })),
  );
  if (knockouts.length > 0)
    await tx.execute(sql`
      INSERT INTO job_knockouts (job_id, kind, text, confidence, quote_start, quote_end,
                                 detail, content_hash)
      SELECT job_id, kind, quote, CASE WHEN source = 'detector' THEN 1 ELSE 0.8 END,
             quote_start, quote_end, detail, content_hash
        FROM jsonb_to_recordset(${json(knockouts)}) AS x(
          job_id uuid, kind text, quote text, source text, quote_start integer,
          quote_end integer, detail text, content_hash text)`);
}

/** T-854: the kind the rules read, for the writes that carry one; the model step carries none. */
async function writeEarlyCareer(tx: Tx, writes: readonly EnrichedJobWrite[]): Promise<void> {
  const rows = writes.flatMap((w) =>
    w.earlyCareer === undefined
      ? []
      : [
          {
            id: w.jobId,
            kind: w.earlyCareer.kind,
            too_much: w.earlyCareer.kind === null ? null : w.earlyCareer.askedTooMuch,
          },
        ],
  );
  if (rows.length === 0) return;
  await tx.execute(sql`
    UPDATE jobs SET early_career_kind = r.kind, early_career_asked_too_much = r.too_much
    FROM jsonb_to_recordset(${json(rows)}) AS r(id uuid, kind text, too_much boolean)
    WHERE jobs.id = r.id
      AND (jobs.early_career_kind IS DISTINCT FROM r.kind
           OR jobs.early_career_asked_too_much IS DISTINCT FROM r.too_much)`);
}

const columnsOf = (w: EnrichedJobWrite) => ({
  id: w.jobId,
  title_id: w.titleId,
  title_match_score: w.titleMatchScore,
  seniority: w.seniority,
  seniority_source: w.senioritySource,
  remote_type: w.remoteType,
  comp_min: int4OrNull(w.comp?.min),
  comp_max: int4OrNull(w.comp?.max),
  pay_min: w.comp?.min ?? null,
  pay_max: w.comp?.max ?? null,
  comp_currency: w.comp?.currency ?? null,
  comp_period: w.comp?.period ?? null,
  comp_source: w.comp?.source ?? null,
  pay_orig_min: w.comp?.original?.min ?? null,
  pay_orig_max: w.comp?.original?.max ?? null,
  enrich_status: w.awaitsModel === true ? 'pending' : 'done',
  enrich_level: w.level,
  content_hash: w.contentHash,
});

/**
 * Writes the normalized columns of these jobs, replaces their locations and, where the enrichment is
 * not the one already applied, their requirements and knockouts. One transaction, so readers see
 * either the old or the new set. Returns the ids written: a job whose content changed meanwhile is
 * left out and stays in line. `regroup` also puts the job in line for its role again, because the
 * places and the title are part of what makes two postings the same.
 */
export async function applyEnrichments(
  tx: Tx,
  writes: readonly EnrichedJobWrite[],
  options: { readonly regroup?: boolean } = {},
): Promise<string[]> {
  if (writes.some((w) => w.level === 'full' && w.enrichment === null))
    throw new Error('a full enrichment write needs the model enrichment');
  if (writes.length === 0) return [];
  const current = await tx.execute<{
    id: string;
    content_hash: string | null;
    enriched_hash: string | null;
  }>(sql`
    SELECT id, content_hash, enriched_hash FROM jobs
     WHERE id = ANY(${idArray(writes.map((w) => w.jobId))}) ORDER BY id FOR UPDATE`);
  const before = new Map(current.rows.map((r) => [r.id, r]));
  const live = writes.filter((w) => before.get(w.jobId)?.content_hash === w.contentHash);
  if (live.length === 0) return [];
  await tx.execute(sql`
    UPDATE jobs SET
      title_id = r.title_id, title_match_score = r.title_match_score,
      seniority = r.seniority, seniority_source = r.seniority_source,
      remote_type = r.remote_type, comp_min = r.comp_min, comp_max = r.comp_max,
      pay_min = r.pay_min, pay_max = r.pay_max,
      comp_currency = r.comp_currency, comp_period = r.comp_period, comp_source = r.comp_source,
      pay_orig_min = r.pay_orig_min, pay_orig_max = r.pay_orig_max,
      enrich_status = r.enrich_status, enrich_level = r.enrich_level,
      enrich_attempts = CASE WHEN r.enrich_status = 'pending' THEN 0 ELSE jobs.enrich_attempts END,
      enriched_hash = r.content_hash, enriched_at = now(),
      dedupe_fingerprint = CASE WHEN ${options.regroup === true} THEN NULL
                                ELSE jobs.dedupe_fingerprint END,
      enrich_claimed_at = NULL, content_changed_at = now()
    FROM jsonb_to_recordset(${json(live.map(columnsOf))}) AS r(
      id uuid, title_id uuid, title_match_score double precision, seniority text,
      seniority_source text, remote_type text, comp_min integer, comp_max integer,
      pay_min bigint, pay_max bigint, comp_currency text, comp_period text, comp_source text,
      pay_orig_min numeric, pay_orig_max numeric,
      enrich_status text, enrich_level text, content_hash text)
    WHERE jobs.id = r.id`);
  await writeEarlyCareer(tx, live);
  await replaceLocations(tx, live);
  await replaceModelRows(
    tx,
    live.filter(
      (w) => before.get(w.jobId)?.enriched_hash !== w.contentHash || w.enrichment !== null,
    ),
  );
  return live.map((w) => w.jobId);
}

/** `applyEnrichments` for one job: false when its content changed meanwhile. */
export async function applyEnrichment(tx: Tx, w: EnrichedJobWrite): Promise<boolean> {
  return (await applyEnrichments(tx, [w])).length === 1;
}
