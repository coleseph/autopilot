/**
 * Vector recall for matching (T-831, closes F-58). The search used to take the 800 nearest of all
 * open jobs and only then drop what a person cannot get, which left a fraction of the pool once
 * most jobs were not fully enriched. Here the filters are part of the search:
 *
 *  - one index scan that goes on until `limit` jobs passed the filters (pgvector's iterative scan),
 *    joined to `jobs` row by row, so a filter costs a lookup and never a second pass;
 *  - for a person limited to places that hold a small share of the jobs (a town, one metro area, a
 *    few states), an exact search over the jobs of those places as well, because a filter that
 *    leaves a few percent of the jobs starves the index scan (T-886). It ranks on the half-precision
 *    copy of the vector that lies inside the row (`job_embeddings.half`).
 *
 * A job takes part once the rules have run on it (`enrich_level` basic or full). One posting stands
 * for a role: the role's primary posting, never a copy. Unknown data never filters, as in
 * `hardFilter` (packages/core/src/scoring/fit.ts), which still runs on every job recalled here.
 * To add a filter: one field in RecallFilter and one line in `eligible` (employment type, T-830).
 */
import { sql, type SQL } from 'drizzle-orm';
import type { Tx } from './tx.js';
import { boardVisibleTo, onUnconfirmedBoard } from './board-visibility.js';
import { notAutoFlagged } from './posting-auto-flag.js';
import { textArray, uuidArray } from './sql-arrays.js';
import { EMBEDDING_DIMS, toVectorLiteral, type RecallHit } from './vector.js';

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
  /**
   * The job states no employment type, or only a guess from its title (source not `ats`), or one of
   * these. A guessed type never leaves a job out.
   */
  readonly employmentTypes?: readonly string[] | undefined;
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
  /** Instead of LOCAL_EXACT_MAX, for measuring; 0 leaves the exact search out. */
  readonly areaExactMax?: number | undefined;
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
/**
 * Beside an exact search of a person's areas (T-886) the index is needed only for the jobs outside
 * them that the filter still allows: remote ones and ones with no known place. First the nearest
 * RECALL_EF_SEARCH jobs of all are looked at once. When at least this many of them are such jobs
 * (8%), there are enough for the index and the full scan runs for them; when fewer, a full scan
 * would visit its 20,000 entries for a thin answer (150 to 250 ms, measured), so the ones just
 * found are the answer.
 */
export const OUTSIDE_DENSE_MIN = 64;
/**
 * A person's areas with at most this many located jobs, open or closed, are ranked exactly as well
 * (T-886). Above it the filter leaves enough of the jobs for the index scan; measured in
 * docs/runbooks/match-recall.md, which also says when to raise it.
 */
export const LOCAL_EXACT_MAX = 50_000;
/**
 * The exact search ranks the area's vectors first and looks up only the nearest of them in `jobs`
 * for the other filters: this many times `limit`. A lookup costs three times a comparison. When
 * the filters leave fewer than `limit` of those, it ranks again with the filters first.
 */
const LOCAL_FIRST_FACTOR = 5;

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

/**
 * The filters on `jobs j`. Kept in one place so the index search and the exact one agree.
 * `outsideAreas` leaves out the jobs that have a place in the person's areas: what is left of the
 * filter once those were searched exactly (remote jobs and jobs with no known place in the US).
 */
export function eligible(filter: RecallFilter = {}, outsideAreas = false): SQL {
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
  if (some(filter.employmentTypes)) {
    parts.push(sql`(j.employment_type IS NULL OR j.employment_type_source IS DISTINCT FROM 'ats'
      OR j.employment_type = ANY(${texts(filter.employmentTypes)}))`);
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
    const elsewhere = sql`j.remote_type = 'remote'
      OR NOT EXISTS (SELECT 1 FROM job_locations l WHERE l.job_id = j.id AND ${US_PLACE})`;
    parts.push(
      outsideAreas
        ? sql`(${elsewhere})`
        : sql`(${elsewhere}
      OR EXISTS (SELECT 1 FROM job_locations l WHERE l.job_id = j.id AND ${US_PLACE}
                  AND ${inAreas(filter.areas)}))`,
    );
  }
  return sql.join(parts, sql` AND `);
}

/**
 * The plan is fixed for these searches: the planner has no statistics for "nearest with a filter"
 * and at times reads every vector instead (a second, measured). Local to the transaction, and put
 * back before this returns so the caller's other queries are planned as usual. "Back" is `on`, the
 * default, not the value before: no caller sets these switches itself.
 *
 * `jit` is among them since T-886: a filter with a country or a place makes the plan's estimated
 * cost cross the point where Postgres compiles the query first, which takes 40 ms for a search of
 * 20 (measured: 56 to 63 ms at the median against 18 to 24).
 */
const PINS = ['jit', 'enable_seqscan', 'enable_hashjoin', 'enable_mergejoin', 'enable_bitmapscan'];

async function pinned<T>(
  tx: Tx,
  efSearch: number,
  /** Whether the scan goes on past its first `efSearch` entries until enough jobs passed. */
  goesOn: boolean,
  run: () => Promise<T>,
): Promise<T> {
  const set = (name: string, value: string): SQL => sql`set_config(${name}, ${value}, true)`;
  await tx.execute(
    sql`SELECT ${sql.join(
      [
        ...PINS.map((p) => set(p, 'off')),
        set('hnsw.ef_search', String(efSearch)),
        set('hnsw.iterative_scan', goesOn ? 'relaxed_order' : 'off'),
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

export interface RecallRow extends Record<string, unknown> {
  job_id: string;
  distance: number;
}

export interface AreaExactOptions {
  readonly model: string;
  readonly limit: number;
  /** The filters on `jobs j`, as the index search applies them. */
  readonly where: SQL;
  readonly max?: number | undefined;
}

/**
 * The `limit` nearest jobs among those with a place in `areas` that pass `where`, ranked exactly
 * on the half-precision vectors; null when the areas hold more than `max` located jobs, and the
 * search was left out. Half precision orders the nearest 200 as full precision does (measured:
 * 200 of 200).
 *
 * Call it before the plan is fixed: the areas are read through several indexes at once, and a
 * large area is cheaper to join by reading the vectors' table once.
 */
export async function areaExact(
  tx: Tx,
  query: readonly number[],
  areas: readonly RecallArea[],
  options: AreaExactOptions,
): Promise<RecallRow[] | null> {
  const max = Math.trunc(options.max ?? LOCAL_EXACT_MAX);
  if (max < 1) return null;
  const q = sql`${toVectorLiteral(query)}::halfvec(${sql.raw(String(EMBEDDING_DIMS))})`;
  const first = LOCAL_FIRST_FACTOR * options.limit;
  // Each step is a CTE of its own so that the planner cannot reorder them: left to itself it at
  // times sorts every vector in the table by distance and looks for the area's jobs among them
  // (4 seconds, measured).
  const area = sql`area AS MATERIALIZED (
        SELECT DISTINCT l.job_id FROM job_locations l
        WHERE ${US_PLACE} AND ${inAreas(areas)}
        LIMIT ${max + 1})`;
  const fits = sql`(SELECT count(*) FROM area) <= ${max}`;
  type Out = { area: number; ranked: number; job_id: string | null; distance: number | null };
  // The area's vectors ranked, then the other filters on the nearest `first` only.
  const rankFirst = () =>
    tx.execute<Out>(sql`
      WITH ${area},
      compared AS MATERIALIZED (
        SELECT e.job_id, e.half <=> ${q} AS distance
        FROM area a JOIN job_embeddings e ON e.job_id = a.job_id AND e.model = ${options.model}
        WHERE ${fits}),
      ranked AS MATERIALIZED (
        SELECT job_id, distance FROM compared ORDER BY distance, job_id LIMIT ${first})
      SELECT n.area, n.ranked, x.job_id, x.distance
      FROM (SELECT (SELECT count(*) FROM area)::int AS area,
                   (SELECT count(*) FROM ranked)::int AS ranked) n
      LEFT JOIN LATERAL (
        SELECT r.job_id, r.distance FROM ranked r JOIN jobs j ON j.id = r.job_id
        WHERE ${options.where}
        ORDER BY r.distance, r.job_id
        LIMIT ${options.limit}) x ON true`);
  // The other filters on every job of the area, then the vectors of what is left.
  const filterFirst = () =>
    tx.execute<Out>(sql`
      WITH ${area},
      allowed AS MATERIALIZED (
        SELECT j.id FROM area a JOIN jobs j ON j.id = a.job_id
        WHERE ${fits} AND ${options.where}),
      compared AS MATERIALIZED (
        SELECT e.job_id, e.half <=> ${q} AS distance
        FROM allowed a JOIN job_embeddings e ON e.job_id = a.id AND e.model = ${options.model})
      SELECT 0 AS area, 0 AS ranked, job_id, distance FROM compared
      ORDER BY distance, job_id
      LIMIT ${options.limit}`);
  // Compiling these queries costs more than running them (measured: 90 to 240 ms against 50).
  // Put back as it was: a caller's own queries may be on a server that has it off.
  const before = await tx.execute<{ jit: string }>(
    sql`SELECT current_setting('jit') AS jit, set_config('jit', 'off', true)`,
  );
  let res = await rankFirst();
  const fitted = (res.rows[0]?.area ?? 0) <= max;
  const found = res.rows.filter((r) => r.job_id !== null).length;
  if (fitted && found < options.limit && (res.rows[0]?.ranked ?? 0) >= first) {
    res = await filterFirst();
  }
  await tx.execute(sql`SELECT set_config('jit', ${before.rows[0]?.jit ?? 'on'}, true)`);
  if (!fitted) return null;
  return res.rows.flatMap((r) =>
    r.job_id === null || r.distance === null ? [] : [{ job_id: r.job_id, distance: r.distance }],
  );
}

/**
 * Up to `limit` jobs nearest to `query` among those the filter allows, nearest first. A person
 * limited to places with at most LOCAL_EXACT_MAX located jobs also gets the nearest `limit` of
 * those, ranked exactly, so the list can be up to twice `limit` long. Their similarity comes from
 * the half-precision vectors and differs from the full-precision one by about a thousandth.
 */
export async function recallJobs(
  tx: Tx,
  query: readonly number[],
  options: MatchRecallOptions,
): Promise<RecallHit[]> {
  const q = sql`${toVectorLiteral(query)}::vector`;
  const only = options.restrictTo;
  const rest = sql`AND ${boardVisibleTo('j', options.userId)} ${
    only === undefined ? sql`` : sql`AND j.id = ANY(${uuids(only)})`
  }`;
  const where = sql`${eligible(options.filter)} ${rest}`;
  const ef = Math.min(1000, Math.max(options.efSearch ?? RECALL_EF_SEARCH, options.limit));
  const areas = options.filter?.areas;
  const exact = some(areas)
    ? await areaExact(tx, query, areas, {
        model: options.model,
        limit: options.limit,
        where,
        max: options.areaExactMax,
      })
    : null;
  const nearest = (goesOn: boolean, allowed: SQL) =>
    pinned(tx, ef, goesOn, () =>
      tx.execute<RecallRow>(sql`
        WITH near AS MATERIALIZED (
          SELECT e.job_id, e.vector <=> ${q} AS distance
          FROM job_embeddings e JOIN jobs j ON j.id = e.job_id
          WHERE e.model = ${options.model} AND ${allowed}
          ORDER BY e.vector <=> ${q}
          LIMIT ${options.limit})
        SELECT job_id, distance FROM near ORDER BY distance, job_id`),
    );
  let near;
  if (exact === null) near = await nearest(true, where);
  else {
    // The areas are done: the index is searched for what lies outside them, if that is enough.
    const outside = sql`${eligible(options.filter, true)} ${rest}`;
    near = await nearest(false, outside);
    const n = near.rows.length;
    if (n < options.limit && n >= OUTSIDE_DENSE_MIN) near = await nearest(true, outside);
  }
  const seen = new Set(near.rows.map((r) => r.job_id));
  const rows = [...near.rows, ...(exact ?? []).filter((r) => !seen.has(r.job_id))];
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
