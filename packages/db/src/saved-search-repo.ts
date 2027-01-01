/**
 * Saved searches (T-963), in the caller's own user transaction (RLS keys every row to the caller).
 * The name and the filters are S2 and never_llm: they are returned to the caller and go nowhere else.
 * A new search, or one whose filters change, starts at the newest job in the index, so it hears about
 * jobs that arrive from then on and never about the ones already there.
 */
import { sql } from 'drizzle-orm';
import { currentSearchSeq } from './job-search-query.js';
import type { Tx } from './tx.js';

// T-963: the matcher and the notice queries ride on this barrel (index.ts is at its line budget).
export * from './saved-search-match.js';
export * from './saved-search-notice.js';

export const SAVED_SEARCH_LIMIT = 25;

export interface SavedSearchRow {
  readonly id: string;
  readonly name: string;
  readonly filters: unknown;
  readonly cadence: 'instant' | 'daily' | 'weekly';
  readonly byEmail: boolean;
  readonly byPush: boolean;
  readonly paused: boolean;
  readonly createdAt: Date;
}

interface Raw extends Record<string, unknown> {
  id: string;
  name: string;
  filters: unknown;
  cadence: SavedSearchRow['cadence'];
  by_email: boolean;
  by_push: boolean;
  paused: boolean;
  created_at: Date | string;
}

const COLS = sql`id, name, filters, cadence, by_email, by_push, paused, created_at`;

const shape = (r: Raw): SavedSearchRow => ({
  id: r.id,
  name: r.name,
  filters: r.filters,
  cadence: r.cadence,
  byEmail: r.by_email,
  byPush: r.by_push,
  paused: r.paused,
  createdAt: new Date(r.created_at),
});

export async function listSavedSearches(tx: Tx, userId: string): Promise<SavedSearchRow[]> {
  const res = await tx.execute<Raw>(
    sql`SELECT ${COLS} FROM saved_searches WHERE user_id = ${userId} ORDER BY created_at, id`,
  );
  return res.rows.map(shape);
}

export interface SavedSearchInput {
  readonly name: string;
  readonly filters: unknown;
  readonly cadence: SavedSearchRow['cadence'];
  readonly byEmail: boolean;
  readonly byPush: boolean;
}

/** Null when the person already has `SAVED_SEARCH_LIMIT` searches. Two creates at once cannot both pass the count. */
export async function createSavedSearch(
  tx: Tx,
  userId: string,
  input: SavedSearchInput,
): Promise<SavedSearchRow | null> {
  await tx.execute(
    sql`SELECT pg_advisory_xact_lock(hashtextextended(${`saved_searches:${userId}`}, 0))`,
  );
  const count = await tx.execute<{ n: string }>(
    sql`SELECT count(*)::text AS n FROM saved_searches WHERE user_id = ${userId}`,
  );
  if (Number(count.rows[0]?.n ?? 0) >= SAVED_SEARCH_LIMIT) return null;
  const seen = await currentSearchSeq(tx);
  const res = await tx.execute<Raw>(sql`
    INSERT INTO saved_searches (user_id, name, filters, cadence, by_email, by_push, seen_seq)
    VALUES (${userId}, ${input.name}, ${JSON.stringify(input.filters)}::jsonb, ${input.cadence},
            ${input.byEmail}, ${input.byPush}, ${seen})
    RETURNING ${COLS}`);
  return shape(res.rows[0] as Raw);
}

export interface SavedSearchChange {
  readonly name?: string | undefined;
  readonly filters?: unknown;
  readonly cadence?: SavedSearchRow['cadence'] | undefined;
  readonly byEmail?: boolean | undefined;
  readonly byPush?: boolean | undefined;
  readonly paused?: boolean | undefined;
}

/** Null when the person has no such search. Changed filters start again from now. */
export async function updateSavedSearch(
  tx: Tx,
  userId: string,
  id: string,
  change: SavedSearchChange,
): Promise<SavedSearchRow | null> {
  const seen = change.filters === undefined ? null : await currentSearchSeq(tx);
  const res = await tx.execute<Raw>(sql`
    UPDATE saved_searches SET
      name = coalesce(${change.name ?? null}, name),
      filters = coalesce(${change.filters === undefined ? null : JSON.stringify(change.filters)}::jsonb, filters),
      cadence = coalesce(${change.cadence ?? null}, cadence),
      by_email = coalesce(${change.byEmail ?? null}::boolean, by_email),
      by_push = coalesce(${change.byPush ?? null}::boolean, by_push),
      paused = coalesce(${change.paused ?? null}::boolean, paused),
      seen_seq = coalesce(${seen}::bigint, seen_seq)
    WHERE id = ${id} AND user_id = ${userId}
    RETURNING ${COLS}`);
  const row = res.rows[0];
  return row === undefined ? null : shape(row);
}

export async function deleteSavedSearch(tx: Tx, userId: string, id: string): Promise<boolean> {
  const res = await tx.execute(
    sql`DELETE FROM saved_searches WHERE id = ${id} AND user_id = ${userId}`,
  );
  return (res.rowCount ?? 0) > 0;
}
