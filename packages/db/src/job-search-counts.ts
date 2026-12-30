/**
 * Counts per filter for the search (T-961 part 4, docs/design/T-961.md D8). Each facet is counted
 * with its own filter left out, over the same query and the other filters, and stops at 10,000:
 * the inner select reads at most `COUNT_CAP + 1` rows, so a broad search costs the same as a narrow
 * one. A facet whose scan hit the cap reports every count as capped ("10,000+" in the UI).
 */
import { sql, type SQL } from 'drizzle-orm';
import { searchFilters, type CountFacet, type RoleSearchInput } from './job-search-query.js';
import type { Tx } from './tx.js';

export const COUNT_CAP = 10_000;
export const COUNT_FACETS: readonly CountFacet[] = ['seniority', 'remote', 'tier', 'sponsorship'];

export interface FacetCount {
  readonly value: string;
  readonly count: number;
  readonly capped: boolean;
}
export type FacetCounts = Readonly<Record<CountFacet, FacetCount[]>>;

const COLUMN: Record<CountFacet, SQL> = {
  seniority: sql`s.seniority`,
  remote: sql`s.remote_type`,
  tier: sql`unnest(s.source_tiers)`,
  sponsorship: sql`s.sponsorship`,
};

async function countFacet(tx: Tx, input: RoleSearchInput, facet: CountFacet, cap: number) {
  const where = searchFilters(input, facet);
  const queryJoin =
    input.q === undefined
      ? sql``
      : sql`CROSS JOIN websearch_to_tsquery('english', ${input.q}) AS tq(q)`;
  const whereSql = where.length === 0 ? sql`` : sql`WHERE ${sql.join(where, sql` AND `)}`;
  const res = await tx.execute<{ value: string | null; n: string; scanned: string }>(sql`
    WITH hit AS (
      SELECT s.role_id, s.seniority, s.remote_type, s.source_tiers, s.sponsorship
      FROM job_search s ${queryJoin} ${whereSql} LIMIT ${cap + 1}),
    total AS (SELECT count(*) AS n FROM hit)
    SELECT v AS value, count(*)::text AS n, (SELECT n FROM total)::text AS scanned
    FROM (SELECT ${COLUMN[facet]} AS v FROM hit s) c
    WHERE v IS NOT NULL GROUP BY v ORDER BY count(*) DESC, v`);
  const capped = res.rows.some((r) => Number(r.scanned) > cap);
  return res.rows.map((r) => ({
    value: r.value ?? '',
    count: Math.min(Number(r.n), cap),
    capped,
  }));
}

/** Counts for every facet; the caller's `sort`, `after` and `limit` play no part. */
export async function countFacets(
  tx: Tx,
  input: RoleSearchInput,
  cap: number = COUNT_CAP,
): Promise<FacetCounts> {
  const out = {} as Record<CountFacet, FacetCount[]>;
  for (const f of COUNT_FACETS) out[f] = await countFacet(tx, input, f, cap);
  return out;
}
