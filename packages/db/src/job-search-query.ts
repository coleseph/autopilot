/**
 * The search query over `job_search` (T-961 part 3, docs/design/T-961.md D5 to D7). Reads only the
 * global read model, in the caller's transaction (the app role has SELECT on it and on nothing
 * that holds another user's data). User input reaches SQL only as bound parameters: the text query
 * goes through `websearch_to_tsquery`, never into a tsquery string.
 *
 * Sorts (D6) depend on nobody but the data, except `for_me`, which the caller chooses and which
 * reads the caller's own matches. Paging is keyset: the last sort key and role id, cut at an
 * `indexed_seq` taken once on page one, so a role that first enters the index later cannot jump
 * into the middle of the list.
 */
import { sql, type SQL } from 'drizzle-orm';
import { textArray, uuidArray } from './sql-arrays.js';
import type { Tx } from './tx.js';

export const SEARCH_SORTS = ['relevant', 'newest', 'pay', 'for_me'] as const;
export type SearchSort = (typeof SEARCH_SORTS)[number];

/** The ghost cut-off of `ghostLevel` 'high' in packages/app-client/src/jobs/view.ts. */
export const GHOST_CUTOFF = 0.7;
/** A place within 300 km of a dense city can match thousands of gazetteer ids; the list is capped (review condition 10). */
export const MAX_RADIUS_PLACES = 2_000;
/** Fixed point of the freshness factor (2026-01-01 UTC): ranking never reads the clock (D6). */
const EPOCH = sql.raw('1767225600');
const MONTH = sql.raw('2592000.0');

export interface RoleSearchInput {
  readonly q?: string;
  readonly titleIds?: readonly string[];
  /** Gazetteer ids of the places within the chosen radius (see `placesWithin`). */
  readonly placeIds?: readonly string[];
  readonly remote?: readonly string[];
  readonly remoteCountries?: readonly string[];
  readonly minPay?: number;
  readonly payCurrency?: string;
  readonly seniority?: readonly string[];
  readonly companyIds?: readonly string[];
  readonly tiers?: readonly string[];
  readonly postedWithinDays?: number;
  readonly sponsorship?: 'stated_yes' | 'not_ruled_out';
  readonly hideGhost?: boolean;
  readonly sort: SearchSort;
  /**
   * T-854: the kinds (best first) that a person's chosen stage puts first. Only the `newest` sort reads it, and
   * only when it is not empty: roles of those kinds come first (an "asked too much" entry-level role behind
   * them), each group newest first. Nothing about the person but the stage they chose reaches SQL.
   */
  readonly stageKinds?: readonly string[];
  /** Required for `for_me`; the only sort that reads anything about the caller. */
  readonly userId?: string;
  /** T-962: leave out the roles this person hid. Their own choice, so it never reorders anything else. */
  readonly hiddenBy?: string;
  readonly now: Date;
  /** The last row of the previous page. `key` is the sort key as `searchRoles` returned it. */
  readonly after?: { readonly key: string | null; readonly roleId: string };
  /** Pages after the first only see roles indexed up to this sequence number. */
  readonly asOf?: number;
  readonly limit: number;
}

export interface RoleSearchHit {
  readonly roleId: string;
  /** The sort key as text: an opaque value to hand back in `after`. */
  readonly key: string | null;
  readonly indexedSeq: number;
}

interface SortSpec {
  readonly expr: SQL;
  /** Text form of the key, and the cast that turns it back. */
  readonly cast: string;
  readonly nullable: boolean;
}

const ISO = `'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'`;

function sortSpec(input: RoleSearchInput): SortSpec {
  switch (input.sort) {
    case 'relevant':
      return {
        expr: sql`(ts_rank_cd(s.doc, tq.q, 32)::float8 * (1 + 0.25 * ln(1 + greatest(extract(epoch from s.first_listed_at) - ${EPOCH}, 0) / ${MONTH})))`,
        cast: 'float8',
        nullable: false,
      };
    case 'pay':
      // One currency only: the others sort with the unstated ones, never above dollars.
      return {
        expr: sql`(CASE WHEN s.pay_currency = ${input.payCurrency ?? 'USD'} THEN coalesce(s.pay_max_annual, s.pay_min_annual) END)`,
        cast: 'bigint',
        nullable: true,
      };
    case 'for_me':
      return { expr: sql`fit.score`, cast: 'float8', nullable: true };
    case 'newest':
      if (input.stageKinds !== undefined && input.stageKinds.length > 0) {
        // One scalar key (the keyset needs one): a lower rank is better, then newer is better.
        const kinds = textArray(input.stageKinds);
        const n = input.stageKinds.length;
        return {
          expr: sql`((10 - (CASE
              WHEN s.early_career_kind IS NULL OR array_position(${kinds}, s.early_career_kind) IS NULL THEN ${sql.raw(String(n + 1))}
              WHEN s.early_career_asked_too_much THEN ${sql.raw(String(n))}
              ELSE array_position(${kinds}, s.early_career_kind) - 1 END)) * 1e10
            + extract(epoch from s.first_listed_at))::float8`,
          cast: 'float8',
          nullable: false,
        };
      }
      return { expr: sql`s.first_listed_at`, cast: 'timestamptz', nullable: false };
  }
}

export type CountFacet = 'seniority' | 'remote' | 'tier' | 'sponsorship';

/** The WHERE conditions of a search; `omit` leaves one facet's own filter out (D8 counts). */
export function searchFilters(input: RoleSearchInput, omit?: CountFacet): SQL[] {
  const w: SQL[] = [];
  if (input.q !== undefined) w.push(sql`s.doc @@ tq.q`);
  if (input.titleIds?.length) w.push(sql`s.title_id = ANY(${uuidArray(input.titleIds)})`);
  if (input.placeIds !== undefined) w.push(sql`s.place_ids && ${uuidArray(input.placeIds)}`);
  if (omit !== 'remote' && input.remote?.length)
    w.push(sql`s.remote_type = ANY(${textArray(input.remote)})`);
  if (input.remoteCountries?.length) {
    // A remote role with no country listed is open to everyone.
    w.push(
      sql`(s.remote_countries = '{}' OR s.remote_countries && ${textArray(input.remoteCountries)})`,
    );
  }
  if (input.minPay !== undefined) {
    w.push(
      sql`coalesce(s.pay_max_annual, s.pay_min_annual) >= ${input.minPay} AND s.pay_currency = ${input.payCurrency ?? 'USD'}`,
    );
  }
  if (omit !== 'seniority' && input.seniority?.length)
    w.push(sql`s.seniority = ANY(${textArray(input.seniority)})`);
  if (input.companyIds?.length) w.push(sql`s.company_id = ANY(${uuidArray(input.companyIds)})`);
  if (omit !== 'tier' && input.tiers?.length)
    w.push(sql`s.source_tiers && ${textArray(input.tiers)}`);
  if (input.postedWithinDays !== undefined) {
    w.push(
      sql`s.first_listed_at >= ${input.now.toISOString()}::timestamptz - make_interval(days => ${input.postedWithinDays})`,
    );
  }
  if (omit !== 'sponsorship' && input.sponsorship === 'stated_yes') {
    w.push(sql`s.sponsorship = 'stated_yes'`);
  }
  if (omit !== 'sponsorship' && input.sponsorship === 'not_ruled_out') {
    w.push(sql`s.sponsorship <> 'stated_no'`);
  }
  if (input.hideGhost === true) {
    w.push(sql`(s.ghost_score IS NULL OR s.ghost_score < ${GHOST_CUTOFF})`);
  }
  if (input.hiddenBy !== undefined) {
    w.push(
      sql`NOT EXISTS (SELECT 1 FROM user_role_marks h JOIN job_roles hr ON hr.id = h.role_id
            WHERE h.user_id = ${input.hiddenBy} AND h.kind = 'hidden'
              AND coalesce(hr.merged_into, hr.id) = s.role_id)`,
    );
  }
  if (input.asOf !== undefined) w.push(sql`s.indexed_seq <= ${input.asOf}`);
  return w;
}

/** The rows after `after`, in the order of the sort (nulls last for the nullable keys). */
function keyset(spec: SortSpec, after: NonNullable<RoleSearchInput['after']>): SQL {
  const v = sql`${after.key}::${sql.raw(spec.cast)}`;
  if (!spec.nullable) return sql`(x.k < ${v} OR (x.k = ${v} AND x.role_id > ${after.roleId}))`;
  if (after.key === null) return sql`(x.k IS NULL AND x.role_id > ${after.roleId})`;
  return sql`(x.k < ${v} OR x.k IS NULL OR (x.k = ${v} AND x.role_id > ${after.roleId}))`;
}

/**
 * One page of role ids with their sort keys, `limit` rows at most (the caller asks for one more to
 * know whether a next page exists). Nothing here is logged: `q` is S1.
 */
/** The statement `searchRoles` runs, for EXPLAIN assertions and the benchmark. */
export function buildSearchSql(input: RoleSearchInput): SQL {
  const spec = sortSpec(input);
  const queryJoin =
    input.q === undefined
      ? sql``
      : sql`CROSS JOIN websearch_to_tsquery('english', ${input.q}) AS tq(q)`;
  // The caller's best score per role (root postings only), under the caller's own row security.
  // Built once from the caller's matches and hash-joined, not looked up for every candidate role.
  const fitWith =
    input.sort === 'for_me'
      ? sql`WITH fit AS (
          SELECT j.role_id, max(m.score) AS score FROM matches m JOIN jobs j ON j.id = m.job_id
          WHERE m.user_id = ${input.userId} AND m.score IS NOT NULL AND j.duplicate_of IS NULL
            AND j.role_id IS NOT NULL
          GROUP BY j.role_id)`
      : sql``;
  const fitJoin = input.sort === 'for_me' ? sql`LEFT JOIN fit ON fit.role_id = s.role_id` : sql``;
  const where = searchFilters(input);
  const whereSql = where.length === 0 ? sql`` : sql`WHERE ${sql.join(where, sql` AND `)}`;
  const after = input.after === undefined ? sql`` : sql`WHERE ${keyset(spec, input.after)}`;
  const nullsLast = spec.nullable ? sql` NULLS LAST` : sql``;
  const text =
    spec.cast === 'timestamptz'
      ? sql`to_char(x.k AT TIME ZONE 'UTC', ${sql.raw(ISO)})`
      : sql`x.k::text`;
  const fromClause = sql`job_search s ${queryJoin} ${fitJoin}`;
  return sql`
    ${fitWith}
    SELECT x.role_id, ${text} AS k, x.indexed_seq::text AS seq
    FROM (SELECT s.role_id, s.indexed_seq, ${spec.expr} AS k FROM ${fromClause} ${whereSql}) x
    ${after}
    ORDER BY x.k DESC${nullsLast}, x.role_id ASC
    LIMIT ${input.limit}`;
}

export async function searchRoles(tx: Tx, input: RoleSearchInput): Promise<RoleSearchHit[]> {
  if (input.sort === 'relevant' && input.q === undefined) {
    throw new Error('searchRoles: relevance needs a text query');
  }
  if (input.sort === 'for_me' && input.userId === undefined) {
    throw new Error('searchRoles: for_me needs the signed-in user');
  }
  const res = await tx.execute<{ role_id: string; k: string | null; seq: string }>(
    buildSearchSql(input),
  );
  return res.rows.map((r) => ({ roleId: r.role_id, key: r.k, indexedSeq: Number(r.seq) }));
}

/**
 * T-854: the stage the person chose on their default profile, or null when they chose none. It is
 * the only thing search reads of their preferences: the graduation month is never read here.
 */
export async function chosenCareerStage(tx: Tx, userId: string): Promise<string | null> {
  const res = await tx.execute<{ career_stage: string | null }>(
    sql`SELECT pp.career_stage FROM profile_preferences pp JOIN profiles p ON p.id = pp.profile_id
         WHERE p.user_id = ${userId} AND p.is_default AND p.archived_at IS NULL LIMIT 1`,
  );
  return res.rows[0]?.career_stage ?? null;
}

/**
 * The newest sequence number of the index, for the `asOf` of page one. A reader sees at most what
 * was committed, and a row that commits later with a lower number can still appear (the sequence is
 * taken inside the writer's transaction); that window is one writer transaction wide.
 */
export async function currentSearchSeq(tx: Tx): Promise<number> {
  const res = await tx.execute<{ last: string }>(
    sql`SELECT (CASE WHEN is_called THEN last_value ELSE 0 END)::text AS last FROM job_search_seq`,
  );
  return Number(res.rows[0]?.last ?? 0);
}

/**
 * The gazetteer places within `radiusKm` of a place, nearest first, the place itself included, at
 * most `MAX_RADIUS_PLACES`. Returns null for an unknown place. No geocoding call: the user picked
 * the place from the gazetteer, so nothing about it leaves us.
 */
export async function placesWithin(
  tx: Tx,
  placeId: string,
  radiusKm: number,
): Promise<{ ids: string[]; truncated: boolean } | null> {
  const degrees = radiusKm / 111 + 0.01;
  const known = await tx.execute(sql`SELECT 1 FROM geo_places WHERE id = ${placeId}`);
  if (known.rows.length === 0) return null;
  // The latitude band is generous; the haversine distance decides.
  const within = await tx.execute<{ id: string }>(sql`
    WITH c AS (SELECT lat, lon FROM geo_places WHERE id = ${placeId}), d AS (
      SELECT g.id,
        2 * 6371 * asin(least(1, sqrt(
          power(sin(radians(g.lat - c.lat) / 2), 2) +
          cos(radians(c.lat)) * cos(radians(g.lat)) * power(sin(radians(g.lon - c.lon) / 2), 2)))) AS km
      FROM geo_places g, c
      WHERE g.lat BETWEEN c.lat - ${degrees} AND c.lat + ${degrees})
    SELECT id FROM d WHERE km <= ${radiusKm} ORDER BY km, id LIMIT ${MAX_RADIUS_PLACES + 1}`);
  const ids = within.rows.map((r) => r.id);
  return { ids: ids.slice(0, MAX_RADIUS_PLACES), truncated: ids.length > MAX_RADIUS_PLACES };
}
