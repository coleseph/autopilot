/**
 * Vector recall for matching (T-831, closes F-58). The search used to take the 800 nearest of all
 * open jobs and only then drop what a person cannot get, which left a fraction of the pool once
 * most jobs were not fully enriched. Here the filters are part of the search:
 *
 *  - one index scan that goes on until `limit` jobs passed the filters (pgvector's iterative scan),
 *    joined to `jobs` row by row, so a filter costs a lookup and never a second pass;
 *  - for a person limited to places with few jobs, an exact search over the jobs of those places as
 *    well, because a filter that leaves a few percent of the jobs starves the index scan.
 *
 * A job takes part once the rules have run on it (`enrich_level` basic or full). One posting stands
 * for a role: the role's primary posting, never a copy. Unknown data never filters, as in
 * `hardFilter` (packages/core/src/scoring/fit.ts), which still runs on every job recalled here.
 * To add a filter (employment type comes with T-830 and T-869): one field in RecallFilter and one
 * line in `eligible`.
 */
import { sql, type SQL } from 'drizzle-orm';
import type { Tx } from './tx.js';
import { boardVisibleTo, onUnconfirmedBoard } from './board-visibility.js';
import { notAutoFlagged } from './posting-auto-flag.js';
import { textArray, uuidArray } from './sql-arrays.js';
import { toVectorLiteral, type RecallHit } from './vector.js';

/** A place a person accepts: a whole state, or a city by name or by a box around it. */
export interface RecallArea {
  readonly region: string;
  readonly city?: string | undefined;
  /** A box that holds the person's radius around the city; jobs with coordinates are matched by it. */
  readonly box?:
    | {
        readonly minLat: number;
        readonly maxLat: number;
        readonly minLon: number;
        readonly maxLon: number;
      }
    | undefined;
}

/** What a job must not contradict. An empty or missing field filters nothing. */
export interface RecallFilter {
  /** Level band: the job's level is unknown or one of these. */
  readonly levels?: readonly string[] | undefined;
  /** The job's work mode is unknown or one of these. */
  readonly workModes?: readonly string[] | undefined;
  /** The job is remote, has no known place, or has a place in one of these countries. */
  readonly countries?: readonly string[] | undefined;
  /** The job is remote, has no known place in the US, or has one in one of these areas. */
  readonly areas?: readonly RecallArea[] | undefined;
  readonly excludedCompanyIds?: readonly string[] | undefined;
}

export interface MatchRecallOptions {
  readonly model: string;
  readonly limit: number;
  /** T-894 D3, a second check only (the vectors are the first): the person the recall is for. */
  readonly userId: string;
  readonly filter?: RecallFilter | undefined;
  readonly efSearch?: number | undefined;
  /** Only these jobs. For a set that is a small share of the open jobs, expect fewer rows. */
  readonly restrictTo?: readonly string[] | undefined;
}

/** The index scan's width. Measured in docs/runbooks/match-recall.md. */
export const RECALL_EF_SEARCH = 800;
/**
 * The most index entries one search visits before it returns what it has (pgvector's own default).
 * A filter that leaves a tenth of the jobs needs about 2,000 for 200 results. One that leaves a
 * hundredth runs to this limit, takes most of a second and returns fewer: matching runs in the
 * background, so the fuller answer is worth more than the time. At 5,000 a filter that leaves a
 * fifth of the jobs already lost a quarter of its answer at 100,000 jobs (measured).
 */
export const RECALL_MAX_SCAN = 20_000;
/** Places with at most this many jobs are searched exactly as well. */
export const LOCAL_EXACT_MAX = 1_000;

const texts = textArray;
const uuids = uuidArray;
const some = <T>(v: readonly T[] | undefined): v is readonly T[] => v !== undefined && v.length > 0;

/** A job's place row `l` lies in one of the areas. */
function inAreas(areas: readonly RecallArea[]): SQL {
  const one = (a: RecallArea): SQL => {
    // job_locations holds `US-WA` or a bare `WA`; a person's area holds the bare code.
    const region = sql`l.region IN (${a.region}, ${`US-${a.region}`})`;
    if (a.city === undefined) return region;
    const named = sql`(l.city = ${a.city} AND ${region})`;
    if (a.box === undefined) return named;
    return sql`(((l.lat IS NULL OR l.lon IS NULL) AND ${named}) OR (l.lat BETWEEN ${a.box.minLat}
      AND ${a.box.maxLat} AND l.lon BETWEEN ${a.box.minLon} AND ${a.box.maxLon}))`;
  };
  return sql`(${sql.join(areas.map(one), sql` OR `)})`;
}

const US_PLACE = sql`l.kind <> 'remote' AND (l.country IS NULL OR l.country = 'US')`;

/** The filters on `jobs j`. Kept in one place so the index search and the exact one agree. */
export function eligible(filter: RecallFilter = {}): SQL {
  const parts: SQL[] = [
    sql`j.closed_at IS NULL AND j.duplicate_of IS NULL AND j.enrich_level <> 'none'`,
    sql`(j.role_id IS NULL OR EXISTS (SELECT 1 FROM job_roles r
          WHERE r.id = j.role_id AND r.primary_job_id = j.id))`,
    notAutoFlagged('j'),
  ];
  if (some(filter.levels)) {
    parts.push(sql`(j.seniority IS NULL OR j.seniority = ANY(${texts(filter.levels)}))`);
  }
  if (some(filter.workModes)) {
    parts.push(sql`(j.remote_type IS NULL OR j.remote_type = ANY(${texts(filter.workModes)}))`);
  }
  if (some(filter.excludedCompanyIds)) {
    parts.push(
      sql`(j.company_id IS NULL OR j.company_id <> ALL(${uuids(filter.excludedCompanyIds)}))`,
    );
  }
  if (some(filter.countries)) {
    parts.push(sql`(j.remote_type = 'remote'
      OR NOT EXISTS (SELECT 1 FROM job_locations l WHERE l.job_id = j.id AND l.kind <> 'remote')
      OR EXISTS (SELECT 1 FROM job_locations l WHERE l.job_id = j.id AND l.kind <> 'remote'
                  AND (l.country IS NULL OR l.country = ANY(${texts(filter.countries)}))))`);
  }
  if (some(filter.areas)) {
    parts.push(sql`(j.remote_type = 'remote'
      OR NOT EXISTS (SELECT 1 FROM job_locations l WHERE l.job_id = j.id AND ${US_PLACE})
      OR EXISTS (SELECT 1 FROM job_locations l WHERE l.job_id = j.id AND ${US_PLACE}
                  AND ${inAreas(filter.areas)}))`);
  }
  return sql.join(parts, sql` AND `);
}

/**
 * The plan is fixed for these searches: the planner has no statistics for "nearest with a filter"
 * and at times reads every vector instead (a second, measured). Local to the transaction, and put
 * back before this returns so the caller's other queries are planned as usual. "Back" is `on`, the
 * default, not the value before: no caller sets these switches itself.
 */
const PINS = ['enable_seqscan', 'enable_hashjoin', 'enable_mergejoin', 'enable_bitmapscan'];

async function pinned<T>(tx: Tx, efSearch: number, run: () => Promise<T>): Promise<T> {
  const set = (name: string, value: string): SQL => sql`set_config(${name}, ${value}, true)`;
  await tx.execute(
    sql`SELECT ${sql.join(
      [
        ...PINS.map((p) => set(p, 'off')),
        set('hnsw.ef_search', String(efSearch)),
        set('hnsw.iterative_scan', 'relaxed_order'),
        set('hnsw.max_scan_tuples', String(RECALL_MAX_SCAN)),
      ],
      sql`, `,
    )}`,
  );
  const out = await run();
  await tx.execute(
    sql`SELECT ${sql.join(
      PINS.map((p) => set(p, 'on')),
      sql`, `,
    )}`,
  );
  return out;
}

interface Row extends Record<string, unknown> {
  job_id: string;
  distance: number;
}

/** The jobs of the person's areas when they are few enough to rank exactly; null when not. */
async function localJobs(tx: Tx, areas: readonly RecallArea[]): Promise<string[] | null> {
  const res = await tx.execute<{ job_id: string }>(sql`
    SELECT DISTINCT l.job_id FROM job_locations l
    JOIN jobs j ON j.id = l.job_id AND j.closed_at IS NULL
    WHERE ${US_PLACE} AND ${inAreas(areas)}
    LIMIT ${LOCAL_EXACT_MAX + 1}`);
  return res.rows.length > LOCAL_EXACT_MAX ? null : res.rows.map((r) => r.job_id);
}

/**
 * Up to `limit` jobs nearest to `query` among those the filter allows, nearest first. A person
 * limited to places with at most LOCAL_EXACT_MAX jobs also gets the nearest `limit` of those,
 * ranked exactly, so the list can be up to twice `limit` long.
 */
export async function recallJobs(
  tx: Tx,
  query: readonly number[],
  options: MatchRecallOptions,
): Promise<RecallHit[]> {
  const q = sql`${toVectorLiteral(query)}::vector`;
  const only = options.restrictTo;
  const where = sql`${eligible(options.filter)} AND ${boardVisibleTo('j', options.userId)} ${
    only === undefined ? sql`` : sql`AND j.id = ANY(${uuids(only)})`
  }`;
  const ef = Math.min(1000, Math.max(options.efSearch ?? RECALL_EF_SEARCH, options.limit));
  const areas = options.filter?.areas;
  // Before the plan is fixed: several areas are read through several index scans at once.
  const local = some(areas) ? await localJobs(tx, areas) : null;
  const rows = await pinned(tx, ef, async () => {
    const near = await tx.execute<Row>(sql`
      WITH near AS MATERIALIZED (
        SELECT e.job_id, e.vector <=> ${q} AS distance
        FROM job_embeddings e JOIN jobs j ON j.id = e.job_id
        WHERE e.model = ${options.model} AND ${where}
        ORDER BY e.vector <=> ${q}
        LIMIT ${options.limit})
      SELECT job_id, distance FROM near ORDER BY distance, job_id`);
    if (local === null || local.length === 0) return near.rows;
    // `+ 0` keeps the index out: every vector of the place is compared.
    const exact = await tx.execute<Row>(sql`
      SELECT e.job_id, e.vector <=> ${q} AS distance
      FROM unnest(${uuids(local)}) AS p(id)
      JOIN jobs j ON j.id = p.id
      JOIN job_embeddings e ON e.job_id = j.id AND e.model = ${options.model}
      WHERE ${where}
      ORDER BY (e.vector <=> ${q}) + 0, e.job_id
      LIMIT ${options.limit}`);
    const seen = new Set(near.rows.map((r) => r.job_id));
    return [...near.rows, ...exact.rows.filter((r) => !seen.has(r.job_id))];
  });
  return rows
    .map((r) => ({ jobId: r.job_id, similarity: 1 - r.distance }))
    .sort((a, b) => b.similarity - a.similarity);
}

/** Recalled jobs one run may send back for the model's fields. */
export const RECALL_UPGRADE_CAP = 40;

/**
 * Marks those of `jobIds` that have only rule-based fields for the model's pass (first given, first
 * taken), and returns their ids. They stay in the results as they are meanwhile. The caller runs the
 * pass on exactly these ids at once (apps/workers match/recall-upgrade.ts): the regular pass gives
 * the model's fields only to titles in demand, and would write them back as they were. A job on a
 * board nobody confirmed is never marked: it keeps rule-based fields whatever the demand (T-894).
 */
export async function markRecalledForUpgrade(
  tx: Tx,
  jobIds: readonly string[],
  cap: number = RECALL_UPGRADE_CAP,
): Promise<string[]> {
  if (jobIds.length === 0 || cap < 1) return [];
  const res = await tx.execute<{ id: string }>(sql`
    UPDATE jobs SET enrich_status = 'pending', enrich_attempts = 0, enrich_claimed_at = NULL
    WHERE id IN (
      SELECT j.id FROM unnest(${uuids(jobIds)}) WITH ORDINALITY AS p(id, at)
      JOIN jobs j ON j.id = p.id
      WHERE j.enrich_level = 'basic' AND j.enrich_status = 'done' AND j.closed_at IS NULL
        AND j.content_hash IS NOT NULL AND NOT ${onUnconfirmedBoard('j')}
      ORDER BY p.at
      LIMIT ${Math.trunc(cap)}
      FOR UPDATE OF j SKIP LOCKED)
    RETURNING id`);
  return res.rows.map((r) => r.id);
}

/**
 * `jobIds` with one posting a role (T-831 AC 2), in the given order: of several postings of one
 * role the role's primary stays, or the first given when the primary is not among them.
 */
export async function onePerRole(tx: Tx, jobIds: readonly string[]): Promise<string[]> {
  if (jobIds.length === 0) return [];
  const res = await tx.execute<{ id: string }>(sql`
    SELECT DISTINCT ON (COALESCE(j.role_id, j.id)) j.id, p.at
    FROM unnest(${uuids(jobIds)}) WITH ORDINALITY AS p(id, at)
    JOIN jobs j ON j.id = p.id
    LEFT JOIN job_roles r ON r.id = j.role_id
    ORDER BY COALESCE(j.role_id, j.id), (r.primary_job_id IS NOT DISTINCT FROM j.id) DESC, p.at`);
  const keep = new Set(res.rows.map((r) => r.id));
  return jobIds.filter((id) => keep.has(id));
}
