/**
 * The boards a live saved search depends on (T-963, W2's open condition on T-823). `refreshSearchBoards`
 * lists, for one search, the boards of the open jobs it covers, by the same filters as the search
 * page, and stores at most BOARDS_PER_SEARCH of them; `app_crawl_board_demand` (migration 0166) then
 * counts those boards as in demand for as long as the search is live. The cap keeps a broad search
 * from putting most boards in demand, which would crowd out the boards people have matches or
 * applications on; the roles read are the newest ROLES_READ indexed, which bounds the work of a
 * search at any index size. Runs in the `saved_search_match` scope; reads no name or text of a search
 * but what the filters need, and the text query goes in as a bound parameter.
 */
import { SavedSearchFilters } from '@autopilot/contracts';
import { sql } from 'drizzle-orm';
import { placesWithin, searchFilters } from './job-search-query.js';
import { toInput, type DueSearch, type SavedFilters } from './saved-search-match.js';
import type { Tx } from './tx.js';

/** Boards one search may put in demand. */
export const BOARDS_PER_SEARCH = 20;
/** A search's boards are listed again after this long. */
const BOARDS_REFRESH_SECONDS = 24 * 3600;
/** The newest indexed roles a search reads to find its boards. */
const ROLES_READ = 2_000;

/** Live searches never listed, or listed longer ago than the refresh time: never listed first. */
export async function dueBoardSearches(tx: Tx, limit: number, now: Date): Promise<DueSearch[]> {
  const res = await tx.execute<{ id: string; user_id: string; filters: unknown }>(sql`
    SELECT id, user_id, filters FROM saved_searches
     WHERE NOT paused
       AND (boards_checked_at IS NULL
            OR boards_checked_at < ${now.toISOString()}::timestamptz - make_interval(secs => ${BOARDS_REFRESH_SECONDS}))
     ORDER BY boards_checked_at NULLS FIRST, id LIMIT ${limit}`);
  const out: DueSearch[] = [];
  const bad: string[] = [];
  for (const r of res.rows) {
    const parsed = SavedSearchFilters.safeParse(r.filters);
    if (parsed.success)
      out.push({ id: r.id, userId: r.user_id, filters: parsed.data as SavedFilters, seenSeq: 0 });
    else bad.push(r.id);
  }
  // Filters that do not parse cover no boards; they are marked looked at, like the matcher does.
  if (bad.length > 0)
    await tx.execute(sql`
      DELETE FROM saved_search_boards WHERE search_id IN (${sql.join(
        bad.map((id) => sql`${id}::uuid`),
        sql`, `,
      )})`);
  if (bad.length > 0)
    await tx.execute(sql`
      UPDATE saved_searches SET boards_checked_at = ${now.toISOString()}::timestamptz
       WHERE id IN (${sql.join(
         bad.map((id) => sql`${id}::uuid`),
         sql`, `,
       )})`);
  return out;
}

/** Replaces one search's boards with the current ones and notes when it did. Returns how many. */
export async function refreshSearchBoards(tx: Tx, search: DueSearch, now: Date): Promise<number> {
  const f = search.filters;
  let placeIds: string[] | undefined;
  if (f.place !== undefined) {
    const within = await placesWithin(tx, f.place, f.radiusKm ?? 50);
    placeIds = within?.ids ?? [];
  }
  const input = toInput(f, placeIds, now);
  const queryJoin =
    input.q === undefined
      ? sql``
      : sql`CROSS JOIN websearch_to_tsquery('english', ${input.q}) AS tq(q)`;
  const filters = searchFilters(input);
  const where = filters.length === 0 ? sql`TRUE` : sql.join(filters, sql` AND `);
  await tx.execute(sql`DELETE FROM saved_search_boards WHERE search_id = ${search.id}`);
  const added = await tx.execute(sql`
    INSERT INTO saved_search_boards (search_id, board_id, user_id, roles)
    SELECT ${search.id}::uuid, j.board_id, ${search.userId}::uuid, count(DISTINCT j.role_id)::smallint
      FROM (SELECT s.role_id FROM job_search s ${queryJoin}
             WHERE ${where} ORDER BY s.indexed_seq DESC LIMIT ${ROLES_READ}) r
      JOIN jobs j ON j.role_id = r.role_id AND j.closed_at IS NULL
      JOIN company_boards b ON b.id = j.board_id AND b.confirmed_via IS NOT NULL
     GROUP BY j.board_id
     ORDER BY count(DISTINCT j.role_id) DESC, j.board_id
     LIMIT ${BOARDS_PER_SEARCH}`);
  await tx.execute(
    sql`UPDATE saved_searches SET boards_checked_at = ${now.toISOString()}::timestamptz WHERE id = ${search.id}`,
  );
  return added.rowCount ?? 0;
}
