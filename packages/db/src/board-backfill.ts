/**
 * T-894 D8: corrects the rows that `upsertBoards` wrote before the change. Safe to run again.
 * Each unconfirmed user board sits alone on a company named from the board (`nameOf`), its jobs
 * follow, and `user_boards` rows are made from `companies.added_by_user_id` and from the decided
 * requests that still exist (`boardOfUrl` says which board an address gives). Run in scope
 * `discovery`. It does not use the network.
 */
import { sql } from 'drizzle-orm';
import type { Tx } from './tx.js';

export interface BackfillNames {
  readonly nameOf: (board: { ats: string; slug: string }) => { name: string; normalized: string };
  readonly boardOfUrl: (url: string) => { ats: string; slug: string } | null;
}

interface UserBoardRow extends Record<string, unknown> {
  readonly id: string;
  readonly ats: string;
  readonly slug: string;
  readonly company_id: string | null;
  readonly name: string | null;
  readonly added_by_user_id: string | null;
  readonly n_boards: number;
}

async function unconfirmedUserBoards(tx: Tx): Promise<UserBoardRow[]> {
  const r = await tx.execute<UserBoardRow>(sql`
    SELECT b.id, b.ats, b.slug, b.company_id, c.name, c.added_by_user_id,
           (SELECT count(*)::int FROM company_boards x WHERE x.company_id = b.company_id) AS n_boards
    FROM company_boards b LEFT JOIN companies c ON c.id = b.company_id
    WHERE b.discovered_via = 'user' AND b.confirmed_via IS NULL
    ORDER BY b.created_at, b.id`);
  return r.rows;
}

/** A board that already sits alone on a company of its own, named by the board. */
function isCorrect(b: UserBoardRow, names: BackfillNames): boolean {
  return (
    b.company_id !== null &&
    b.added_by_user_id === null &&
    b.n_boards === 1 &&
    b.name === names.nameOf(b).name
  );
}

async function boardsLeft(tx: Tx, companyId: string): Promise<number> {
  const r = await tx.execute<{ n: number }>(sql`
    SELECT count(*)::int AS n FROM company_boards WHERE company_id = ${companyId}`);
  return r.rows[0]?.n ?? 0;
}

async function addAdder(tx: Tx, b: UserBoardRow): Promise<void> {
  if (b.added_by_user_id === null) return;
  await tx.execute(sql`
    INSERT INTO user_boards (user_id, board_id) VALUES (${b.added_by_user_id}, ${b.id})
    ON CONFLICT DO NOTHING`);
}

/**
 * A company a user created that holds only this board is kept and renamed: answers saved for it and
 * exclusion lists (arrays with no foreign key) point at its id, and a delete would cascade into the
 * answers and silently break the exclusions. Any other board gets a company of its own.
 */
async function correct(tx: Tx, b: UserBoardRow, names: BackfillNames): Promise<string | null> {
  const { name, normalized } = names.nameOf(b);
  // Counted again here: an earlier board of this run may already have left the company.
  const alone = b.company_id !== null && (await boardsLeft(tx, b.company_id)) === 1;
  if (b.company_id !== null && b.added_by_user_id !== null && alone) {
    await tx.execute(sql`
      UPDATE companies SET name = ${name}, normalized_name = ${normalized}, added_by_user_id = NULL
      WHERE id = ${b.company_id}`);
    await tx.execute(sql`
      UPDATE jobs SET dedupe_fingerprint = NULL, content_changed_at = now() WHERE board_id = ${b.id}`);
    await addAdder(tx, b);
    return null;
  }
  const c = await tx.execute<{ id: string }>(sql`
    INSERT INTO companies (name, normalized_name) VALUES (${name}, ${normalized}) RETURNING id`);
  const id = c.rows[0]?.id ?? null;
  await tx.execute(sql`UPDATE company_boards SET company_id = ${id} WHERE id = ${b.id}`);
  await tx.execute(sql`
    UPDATE jobs SET company_id = ${id}, dedupe_fingerprint = NULL, content_changed_at = now()
    WHERE board_id = ${b.id}`);
  await addAdder(tx, b);
  return b.added_by_user_id !== null ? b.company_id : null;
}

/** A user-created company that other boards still use: it is named by its oldest board, no longer by the typed name. */
async function renameShared(tx: Tx, companyId: string, names: BackfillNames): Promise<void> {
  const left = await tx.execute<{ ats: string; slug: string }>(sql`
    SELECT ats, slug FROM company_boards WHERE company_id = ${companyId}
    ORDER BY created_at, id LIMIT 1`);
  const oldest = left.rows[0];
  if (oldest === undefined) {
    await tx.execute(sql`UPDATE companies SET added_by_user_id = NULL WHERE id = ${companyId}`);
    return;
  }
  const { name, normalized } = names.nameOf(oldest);
  await tx.execute(sql`
    UPDATE companies SET name = ${name}, normalized_name = ${normalized}, added_by_user_id = NULL
    WHERE id = ${companyId}`);
}

async function addRequestedBoards(tx: Tx, names: BackfillNames): Promise<void> {
  const r = await tx.execute<{ user_id: string; url: string }>(sql`
    SELECT DISTINCT user_id, url FROM company_page_requests WHERE state IN ('added', 'exists')`);
  for (const row of r.rows) {
    const board = names.boardOfUrl(row.url);
    if (board === null) continue;
    await tx.execute(sql`
      INSERT INTO user_boards (user_id, board_id)
      SELECT ${row.user_id}, id FROM company_boards
      WHERE ats = ${board.ats} AND slug = ${board.slug} AND confirmed_via IS NULL
      ON CONFLICT DO NOTHING`);
  }
}

export async function backfillUserBoards(
  tx: Tx,
  names: BackfillNames,
): Promise<{ fixed: number; remaining: number }> {
  const shared = new Set<string>();
  let fixed = 0;
  for (const b of await unconfirmedUserBoards(tx)) {
    if (isCorrect(b, names)) continue;
    const old = await correct(tx, b, names);
    if (old !== null) shared.add(old);
    fixed += 1;
  }
  await addRequestedBoards(tx, names);
  for (const id of shared) await renameShared(tx, id, names);
  const remaining = (await unconfirmedUserBoards(tx)).filter((b) => !isCorrect(b, names)).length;
  return { fixed, remaining };
}
