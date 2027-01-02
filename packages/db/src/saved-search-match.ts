/**
 * Matching new jobs to saved searches (T-963 part 2). One search looks only at the roles indexed
 * since it last looked (`seen_seq` up to a ceiling taken once per run), with the same filters as
 * the search page (`searchFilters`), so a saved search and its results can never disagree. A role
 * is alerted at most once per person: the table is unique on (user, role), and a role that is a
 * merged duplicate of one already alerted is skipped too. Runs inside the `saved_search_match`
 * system scope; nothing here reads a search's name, and the text query goes in as a bound parameter.
 */
import { SavedSearchFilters } from '@autopilot/contracts';
import { sql, type SQL } from 'drizzle-orm';
import { placesWithin, searchFilters, type RoleSearchInput } from './job-search-query.js';
import type { Tx } from './tx.js';

/** The most alerts one search can add in one run: a very broad search cannot flood a person. */
export const SAVED_SEARCH_RUN_CAP = 50;

export interface SavedFilters {
  readonly q?: string;
  readonly title?: readonly string[];
  readonly place?: string;
  readonly radiusKm?: number;
  readonly remote?: readonly string[];
  readonly remoteCountry?: readonly string[];
  readonly minPay?: number;
  readonly payCurrency?: string;
  readonly seniority?: readonly string[];
  readonly company?: readonly string[];
  readonly tier?: readonly string[];
  readonly postedWithin?: number;
  readonly sponsorship?: 'stated_yes' | 'not_ruled_out';
  readonly hideGhost?: boolean;
}

export interface DueSearch {
  readonly id: string;
  readonly userId: string;
  readonly filters: SavedFilters;
  readonly seenSeq: number;
}

/** The newest `indexed_seq`; a run matches up to it, so a role indexed during the run waits for the next. */
export async function indexCeiling(tx: Tx): Promise<number> {
  const res = await tx.execute<{ m: string | null }>(
    sql`SELECT max(indexed_seq)::text AS m FROM job_search`,
  );
  return Number(res.rows[0]?.m ?? 0);
}

export interface DueResult {
  readonly searches: DueSearch[];
  /** Live searches whose stored filters no longer parse: skipped, and left for the person to fix. */
  readonly skipped: number;
}

/**
 * Live searches that have not looked at everything up to `ceiling`, the furthest behind first. A
 * search whose stored filters do not parse is skipped and moved up to the ceiling, so it never
 * stops the others and is not read again; saving new filters resets it (the repository does that).
 */
export async function dueSavedSearches(tx: Tx, ceiling: number, limit: number): Promise<DueResult> {
  const res = await tx.execute<{ id: string; user_id: string; filters: unknown; seen_seq: string }>(
    sql`SELECT id, user_id, filters, seen_seq::text AS seen_seq FROM saved_searches
        WHERE NOT paused AND seen_seq < ${ceiling} ORDER BY seen_seq, id LIMIT ${limit}`,
  );
  const searches: DueSearch[] = [];
  const bad: string[] = [];
  for (const r of res.rows) {
    const parsed = SavedSearchFilters.safeParse(r.filters);
    if (!parsed.success) bad.push(r.id);
    else
      searches.push({
        id: r.id,
        userId: r.user_id,
        filters: parsed.data as SavedFilters,
        seenSeq: Number(r.seen_seq),
      });
  }
  if (bad.length > 0) {
    await tx.execute(
      sql`UPDATE saved_searches SET seen_seq = ${ceiling} WHERE id IN (${sql.join(
        bad.map((id) => sql`${id}::uuid`),
        sql`, `,
      )})`,
    );
  }
  return { searches, skipped: bad.length };
}

/** The search-page input for saved filters; the sort is only a placeholder, matching does not rank. */
export function toInput(
  f: SavedFilters,
  placeIds: string[] | undefined,
  now: Date,
): RoleSearchInput {
  return {
    sort: 'newest',
    now,
    limit: SAVED_SEARCH_RUN_CAP,
    ...(f.q === undefined ? {} : { q: f.q }),
    ...(f.title === undefined ? {} : { titleIds: f.title }),
    ...(placeIds === undefined ? {} : { placeIds }),
    ...(f.remote === undefined ? {} : { remote: f.remote }),
    ...(f.remoteCountry === undefined ? {} : { remoteCountries: f.remoteCountry }),
    ...(f.minPay === undefined ? {} : { minPay: f.minPay, payCurrency: f.payCurrency ?? 'USD' }),
    ...(f.seniority === undefined ? {} : { seniority: f.seniority }),
    ...(f.company === undefined ? {} : { companyIds: f.company }),
    ...(f.tier === undefined ? {} : { tiers: f.tier }),
    ...(f.postedWithin === undefined ? {} : { postedWithinDays: f.postedWithin }),
    ...(f.sponsorship === undefined ? {} : { sponsorship: f.sponsorship }),
    ...(f.hideGhost === true ? { hideGhost: true } : {}),
  };
}

/** The statement that records one search's new matches; exported so a test can read its plan. */
export function matchSql(
  search: DueSearch,
  ceiling: number,
  placeIds: string[] | undefined,
  now: Date,
): SQL {
  const input = toInput(search.filters, placeIds, now);
  const queryJoin =
    input.q === undefined
      ? sql``
      : sql`CROSS JOIN websearch_to_tsquery('english', ${input.q}) AS tq(q)`;
  const where = [
    ...searchFilters(input),
    sql`s.indexed_seq > ${search.seenSeq}`,
    sql`s.indexed_seq <= ${ceiling}`,
    // Not alerted already: the role itself, a role merged into it, or the one it was merged into.
    sql`NOT EXISTS (
      SELECT 1 FROM saved_search_alerts a LEFT JOIN job_roles ar ON ar.id = a.role_id
      WHERE a.user_id = ${search.userId}
        AND (a.role_id = s.role_id OR ar.merged_into = s.role_id
             OR a.role_id = (SELECT merged_into FROM job_roles WHERE id = s.role_id)))`,
  ];
  return sql`
    INSERT INTO saved_search_alerts (user_id, role_id, search_id)
    SELECT ${search.userId}, s.role_id, ${search.id}
    FROM job_search s ${queryJoin}
    WHERE ${sql.join(where, sql` AND `)}
    ORDER BY s.indexed_seq
    LIMIT ${SAVED_SEARCH_RUN_CAP}
    ON CONFLICT (user_id, role_id) DO NOTHING`;
}

/**
 * Records the new matches of one search and moves it to `ceiling`. Returns how many alerts it
 * added. A place that no longer exists matches nothing (the search keeps its place in the index).
 */
export async function matchSavedSearch(
  tx: Tx,
  search: DueSearch,
  ceiling: number,
  now: Date,
): Promise<number> {
  const f = search.filters;
  let placeIds: string[] | undefined;
  if (f.place !== undefined) {
    const within = await placesWithin(tx, f.place, f.radiusKm ?? 50);
    placeIds = within?.ids ?? [];
  }
  const added = await tx.execute(matchSql(search, ceiling, placeIds, now));
  await tx.execute(
    sql`UPDATE saved_searches SET seen_seq = ${ceiling} WHERE id = ${search.id} AND seen_seq < ${ceiling}`,
  );
  return added.rowCount ?? 0;
}
