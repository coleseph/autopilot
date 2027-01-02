/**
 * T-894 part 1: a user adds a board, a board is confirmed (import, domain link or staff), and what
 * the count of boards on a company.
 */
import { sql, type SQL } from 'drizzle-orm';
import { notifyCrawlDue } from './crawl-lanes.js';
import type { Tx } from './tx.js';

export async function boardsOnCompany(tx: Tx, companyId: string): Promise<number> {
  const r = await tx.execute<{ n: number }>(sql`
    SELECT count(*)::int AS n FROM company_boards WHERE company_id = ${companyId}`);
  return r.rows[0]?.n ?? 0;
}

export type BoardConfirmation = 'import' | 'domain_link' | 'staff';

/**
 * T-894 D7 (steps 1 and 2): a board becomes its company's own. Locks the board, sets its company and
 * `confirmed_via`, and moves its jobs to that company and always clears their dedupe fingerprint (the key holds the company's name, which an import may just have changed), so the
 * next dedupe pass groups them under the right key. Refuses `import` and `domain_link` while staff
 * have withdrawn the board (`confirm_blocked_at`); this is the one place that is checked.
 */
export async function setBoardConfirmation(
  tx: Tx,
  boardId: string,
  via: BoardConfirmation,
  companyId: string | null,
): Promise<'confirmed' | 'blocked' | 'missing'> {
  const r = await tx.execute<{ company_id: string | null; confirm_blocked_at: string | null }>(sql`
    SELECT company_id, confirm_blocked_at FROM company_boards WHERE id = ${boardId} FOR UPDATE`);
  const row = r.rows[0];
  if (row === undefined) return 'missing';
  if (via !== 'staff' && row.confirm_blocked_at !== null) return 'blocked';
  const company = companyId ?? row.company_id;
  const left = row.company_id;
  await tx.execute(sql`
    UPDATE company_boards SET company_id = ${company}, confirmed_via = ${via},
           confirm_pending_at = NULL, confirm_company_id = NULL WHERE id = ${boardId}`);
  // W2 (T-894): somebody may have excluded the company this board left. It takes the real
  // company's normalized name, so the same-name widening of an exclusion still covers the moved
  // jobs. Only when no other board is on it: a company with other boards keeps its own name.
  if (left !== null && company !== null && left !== company) {
    await tx.execute(sql`
      UPDATE companies SET normalized_name = (SELECT normalized_name FROM companies WHERE id = ${company})
       WHERE id = ${left} AND coalesce((SELECT normalized_name FROM companies WHERE id = ${company}), '') <> ''
         AND NOT EXISTS (SELECT 1 FROM company_boards WHERE company_id = ${left} AND id <> ${boardId})`);
  }
  await tx.execute(sql`
    UPDATE jobs SET company_id = ${company}, dedupe_fingerprint = NULL, content_changed_at = now()
    WHERE board_id = ${boardId}`);
  return 'confirmed';
}

/**
 * A user adds a board (T-894 D1, D2, D3, D6). The board gets a company of its own, named by the
 * caller from the board's own data and never from the typed text, and counts as unconfirmed. The
 * person gets a `user_boards` row every time, also when the board exists already. `visible` says
 * whether everybody sees its jobs (a confirmed board), which is when the request ends as `exists`.
 */
export async function addUserBoardRow(
  tx: Tx,
  input: {
    readonly userId: string;
    readonly company: string;
    readonly normalizedName: string;
    readonly ats: string;
    readonly slug: string;
    readonly url?: string | undefined;
  },
): Promise<{ created: boolean; confirmed: boolean; retired?: true }> {
  let created = false;
  let board = await boardFor(tx, input);
  if (board === undefined) {
    const id = await addUnconfirmedBoardRow(tx, { ...input, discoveredVia: 'user' });
    created = id !== undefined;
    board = id !== undefined ? { id, confirmed: false } : await boardFor(tx, input);
  }
  if (board === undefined) return { created: false, confirmed: false };
  // T-828 D7: a board an operator retired is not read, so nobody gets a row that would bring it back.
  const retired = await tx.execute(sql`
    SELECT 1 FROM company_boards WHERE id = ${board.id} AND retired_at IS NOT NULL AND retired_by = 'operator'`);
  if (retired.rows.length > 0) return { created: false, confirmed: false, retired: true };
  // D6: a board the weekly check retired because nobody had it comes back when somebody adds it.
  await tx.execute(sql`
    UPDATE company_boards SET retired_at = NULL, retired_reason = NULL, confirm_checked_at = NULL
     WHERE id = ${board.id} AND retired_reason = 'unclaimed'`);
  await tx.execute(sql`
    INSERT INTO user_boards (user_id, board_id) VALUES (${input.userId}, ${board.id})
    ON CONFLICT DO NOTHING`);
  if (created) await notifyCrawlDue(tx);
  return { created, confirmed: board.confirmed };
}

/**
 * The one place a board nobody has confirmed is created (T-894 D2 and section 7): a company of its
 * own, named by the caller from the board's own data, and `confirmed_via` left null, so its jobs
 * reach nobody but the people who added it. Used for a board a person adds and for one the source
 * finder's checker accepts (T-971). Returns the new board's id, or undefined when a board with the
 * same source key exists already; then nothing is left behind.
 */
export async function addUnconfirmedBoardRow(
  tx: Tx,
  input: {
    readonly company: string;
    readonly normalizedName: string;
    readonly ats: string;
    readonly slug: string;
    readonly url?: string | undefined;
    readonly discoveredVia: string;
    /** When the board is first due; absent leaves it to the lanes' default. */
    readonly dueAt?: SQL | undefined;
  },
): Promise<string | undefined> {
  const c = await tx.execute<{ id: string }>(sql`
    INSERT INTO companies (name, normalized_name) VALUES (${input.company}, ${input.normalizedName})
    RETURNING id`);
  const companyId = c.rows[0]?.id ?? null;
  const inserted = await tx.execute<{ id: string }>(sql`
    INSERT INTO company_boards (company_id, ats, slug, url, health, discovered_via, due_at)
    VALUES (${companyId}, ${input.ats}, ${input.slug}, ${input.url ?? null}, 'unknown',
            ${input.discoveredVia}, ${input.dueAt ?? sql`NULL`})
    ON CONFLICT DO NOTHING RETURNING id`);
  const id = inserted.rows[0]?.id;
  if (id === undefined && companyId !== null)
    await tx.execute(sql`DELETE FROM companies WHERE id = ${companyId}`);
  return id;
}

/** The board with the input's source key (T-971 D1), however its slug or address is written. */
async function boardFor(
  tx: Tx,
  input: { readonly ats: string; readonly slug: string; readonly url?: string | undefined },
): Promise<{ id: string; confirmed: boolean } | undefined> {
  const r = await tx.execute<{ id: string; confirmed_via: string | null }>(sql`
    SELECT id, confirmed_via FROM company_boards
    WHERE source_key = app_source_key(${input.ats}, ${input.slug}, ${input.url ?? null})`);
  const row = r.rows[0];
  return row === undefined ? undefined : { id: row.id, confirmed: row.confirmed_via !== null };
}

/** Boards a person added that are not confirmed: their quota counts these (T-894 D3). */
export async function countUnconfirmedBoardsOf(tx: Tx, userId: string): Promise<number> {
  const r = await tx.execute<{ n: string }>(sql`
    SELECT count(*)::text AS n FROM user_boards u
    JOIN company_boards b ON b.id = u.board_id
    WHERE u.user_id = ${userId} AND b.confirmed_via IS NULL`);
  return Number(r.rows[0]?.n ?? 0);
}
