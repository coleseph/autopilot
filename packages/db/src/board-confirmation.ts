/**
 * T-894 part 1: a user adds a board, a board is confirmed (import, domain link or staff), and what
 * is left of a company after its board moved to another one.
 */
import { sql } from 'drizzle-orm';
import { notifyCrawlDue } from './crawl-lanes.js';
import { companyHasAnswers } from './question-answers.js';
import type { Tx } from './tx.js';

export async function boardsOnCompany(tx: Tx, companyId: string): Promise<number> {
  const r = await tx.execute<{ n: number }>(sql`
    SELECT count(*)::int AS n FROM company_boards WHERE company_id = ${companyId}`);
  return r.rows[0]?.n ?? 0;
}

/**
 * Removes the company a board left, only when a query shows that nothing refers to it: no board,
 * job, contact, outreach crawl, saved answer, or entry in either `excluded_company_ids` array.
 */
export async function dropUnusedCompany(tx: Tx, companyId: string): Promise<void> {
  // The worker cannot read other people's rows (row security), so the foreign keys are the last
  // check for contacts and crawls: a refused delete inside this savepoint keeps the company.
  if (await companyHasAnswers(tx, companyId)) return;
  try {
    await tx.transaction(async (sp) => {
      await sp.execute(sql`
        DELETE FROM companies c WHERE c.id = ${companyId}
          AND NOT EXISTS (SELECT 1 FROM company_boards x WHERE x.company_id = c.id)
          AND NOT EXISTS (SELECT 1 FROM jobs x WHERE x.company_id = c.id)
          AND NOT EXISTS (SELECT 1 FROM contacts x WHERE x.company_id = c.id)
          AND NOT EXISTS (SELECT 1 FROM outreach_crawls x WHERE x.company_id = c.id)
          AND NOT EXISTS (SELECT 1 FROM profile_preferences x WHERE c.id = ANY(x.excluded_company_ids))
          AND NOT EXISTS (SELECT 1 FROM send_approvals x WHERE c.id = ANY(x.excluded_company_ids))`);
    });
  } catch (error) {
    if ((error as { cause?: { code?: string } }).cause?.code !== '23503') throw error;
  }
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
  await tx.execute(sql`
    UPDATE company_boards SET company_id = ${company}, confirmed_via = ${via} WHERE id = ${boardId}`);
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
): Promise<{ created: boolean; confirmed: boolean }> {
  let created = false;
  let board = await boardFor(tx, input.ats, input.slug);
  if (board === undefined) {
    const c = await tx.execute<{ id: string }>(sql`
      INSERT INTO companies (name, normalized_name) VALUES (${input.company}, ${input.normalizedName})
      RETURNING id`);
    const inserted = await tx.execute<{ id: string }>(sql`
      INSERT INTO company_boards (company_id, ats, slug, url, health, discovered_via)
      VALUES (${c.rows[0]?.id ?? null}, ${input.ats}, ${input.slug}, ${input.url ?? null}, 'unknown', 'user')
      ON CONFLICT (ats, slug) DO NOTHING RETURNING id`);
    created = inserted.rows.length > 0;
    if (!created && c.rows[0] !== undefined)
      await tx.execute(sql`DELETE FROM companies WHERE id = ${c.rows[0].id}`);
    board = created
      ? { id: inserted.rows[0]?.id ?? '', confirmed: false }
      : await boardFor(tx, input.ats, input.slug);
  }
  if (board === undefined) return { created: false, confirmed: false };
  await tx.execute(sql`
    INSERT INTO user_boards (user_id, board_id) VALUES (${input.userId}, ${board.id})
    ON CONFLICT DO NOTHING`);
  if (created) await notifyCrawlDue(tx);
  return { created, confirmed: board.confirmed };
}

async function boardFor(
  tx: Tx,
  ats: string,
  slug: string,
): Promise<{ id: string; confirmed: boolean } | undefined> {
  const r = await tx.execute<{ id: string; confirmed_via: string | null }>(sql`
    SELECT id, confirmed_via FROM company_boards WHERE ats = ${ats} AND slug = ${slug}`);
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
