/**
 * T-894 D8: corrects the rows that `upsertBoards` wrote before the change. Safe to run again.
 * Each unconfirmed user board gets a company of its own named from the board (`nameOf`), its jobs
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
}

async function unconfirmedUserBoards(tx: Tx): Promise<UserBoardRow[]> {
  const r = await tx.execute<UserBoardRow>(sql`
    SELECT b.id, b.ats, b.slug, b.company_id, c.name, c.added_by_user_id
    FROM company_boards b LEFT JOIN companies c ON c.id = b.company_id
    WHERE b.discovered_via = 'user' AND b.confirmed_via IS NULL
    ORDER BY b.created_at, b.id`);
  return r.rows;
}

async function giveOwnCompany(tx: Tx, b: UserBoardRow, names: BackfillNames): Promise<void> {
  const { name, normalized } = names.nameOf(b);
  const c = await tx.execute<{ id: string }>(sql`
    INSERT INTO companies (name, normalized_name) VALUES (${name}, ${normalized}) RETURNING id`);
  const id = c.rows[0]?.id ?? null;
  await tx.execute(sql`UPDATE company_boards SET company_id = ${id} WHERE id = ${b.id}`);
  await tx.execute(sql`
    UPDATE jobs SET company_id = ${id}, dedupe_fingerprint = NULL, content_changed_at = now()
    WHERE board_id = ${b.id}`);
  if (b.added_by_user_id !== null)
    await tx.execute(sql`
      INSERT INTO user_boards (user_id, board_id) VALUES (${b.added_by_user_id}, ${b.id})
      ON CONFLICT DO NOTHING`);
}

/** An old company that a user created: deleted when nothing refers to it, else named by its oldest board. */
async function retireOldCompany(tx: Tx, companyId: string, names: BackfillNames): Promise<void> {
  const left = await tx.execute<{ ats: string; slug: string }>(sql`
    SELECT ats, slug FROM company_boards WHERE company_id = ${companyId}
    ORDER BY created_at, id LIMIT 1`);
  const oldest = left.rows[0];
  if (oldest !== undefined) {
    const { name, normalized } = names.nameOf(oldest);
    await tx.execute(sql`
      UPDATE companies SET name = ${name}, normalized_name = ${normalized}, added_by_user_id = NULL
      WHERE id = ${companyId}`);
    return;
  }
  await tx.execute(sql`SAVEPOINT backfill_old_company`);
  try {
    await tx.execute(sql`DELETE FROM companies WHERE id = ${companyId}`);
    await tx.execute(sql`RELEASE SAVEPOINT backfill_old_company`);
  } catch {
    await tx.execute(sql`ROLLBACK TO SAVEPOINT backfill_old_company`);
    await tx.execute(sql`UPDATE companies SET added_by_user_id = NULL WHERE id = ${companyId}`);
  }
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
  const old = new Set<string>();
  let fixed = 0;
  for (const b of await unconfirmedUserBoards(tx)) {
    const expected = names.nameOf(b).name;
    if (b.company_id !== null && b.added_by_user_id === null && b.name === expected) continue;
    await giveOwnCompany(tx, b, names);
    if (b.company_id !== null && b.added_by_user_id !== null) old.add(b.company_id);
    fixed += 1;
  }
  await addRequestedBoards(tx, names);
  for (const id of old) await retireOldCompany(tx, id, names);
  const left = await unconfirmedUserBoards(tx);
  const remaining = left.filter(
    (b) => b.company_id === null || b.added_by_user_id !== null || b.name !== names.nameOf(b).name,
  ).length;
  return { fixed, remaining };
}
