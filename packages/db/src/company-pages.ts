/**
 * Careers pages users ask to add (T-951). The API inserts and lists as the user (`withUserTx`); a
 * worker claims pending rows and writes the outcome inside `withSystemTx` scope `discovery`. No
 * network I/O inside either transaction.
 */
import { sql } from 'drizzle-orm';
import type { Tx } from './tx.js';

export interface CompanyPageRow {
  readonly id: string;
  readonly userId: string;
  readonly company: string;
  readonly url: string;
  readonly state: 'pending' | 'added' | 'exists' | 'rejected';
  readonly reason: string | null;
  readonly createdAt: Date;
  readonly decidedAt: Date | null;
}

type RawRow = {
  id: string;
  user_id: string;
  company: string;
  url: string;
  state: CompanyPageRow['state'];
  reason: string | null;
  created_at: Date | string;
  decided_at: Date | string | null;
};

const COLUMNS = sql`id, user_id, company, url, state, reason, created_at, decided_at`;

const toRow = (r: RawRow): CompanyPageRow => ({
  id: r.id,
  userId: r.user_id,
  company: r.company,
  url: r.url,
  state: r.state,
  reason: r.reason,
  createdAt: new Date(r.created_at),
  decidedAt: r.decided_at === null ? null : new Date(r.decided_at),
});

/** The signed-in user's requests, newest first (RLS limits the rows to theirs). */
export async function listCompanyPages(tx: Tx, limit = 50): Promise<CompanyPageRow[]> {
  const r = await tx.execute<RawRow>(
    sql`SELECT ${COLUMNS} FROM company_page_requests ORDER BY created_at DESC, id DESC LIMIT ${limit}`,
  );
  return r.rows.map(toRow);
}

/** Pages the signed-in user has waiting or added; what the per-user cap counts. */
export async function countActiveCompanyPages(tx: Tx): Promise<number> {
  const r = await tx.execute<{ n: string }>(
    sql`SELECT count(*)::text AS n FROM company_page_requests WHERE state IN ('pending', 'added')`,
  );
  return Number(r.rows[0]?.n ?? 0);
}

/** Serialises one user's requests inside the transaction, so parallel posts cannot overshoot a cap. */
export async function lockCompanyPages(tx: Tx, userId: string): Promise<void> {
  await tx.execute(
    sql`SELECT pg_advisory_xact_lock(hashtextextended(${'company_pages:' + userId}, 0))`,
  );
}

export async function countPendingCompanyPages(tx: Tx): Promise<number> {
  const r = await tx.execute<{ n: string }>(
    sql`SELECT count(*)::text AS n FROM company_page_requests WHERE state = 'pending'`,
  );
  return Number(r.rows[0]?.n ?? 0);
}

/**
 * A new request for the signed-in user: pending, or already refused with a reason when the address
 * can be refused without a fetch (not https, a forbidden site).
 */
export async function insertCompanyPage(
  tx: Tx,
  input: {
    readonly userId: string;
    readonly company: string;
    readonly url: string;
    readonly refusedBecause?: string;
  },
): Promise<CompanyPageRow> {
  const refused = input.refusedBecause;
  const r = await tx.execute<RawRow>(
    refused === undefined
      ? sql`INSERT INTO company_page_requests (user_id, company, url)
            VALUES (${input.userId}, ${input.company}, ${input.url})
            RETURNING ${COLUMNS}`
      : sql`INSERT INTO company_page_requests (user_id, company, url, state, reason, decided_at)
            VALUES (${input.userId}, ${input.company}, ${input.url}, 'rejected', ${refused}, now())
            RETURNING ${COLUMNS}`,
  );
  const row = r.rows[0];
  if (row === undefined) throw new Error('company page request was not stored');
  return toRow(row);
}

/** A claim not finished within this long is taken again (a task that died mid-check). */
export const COMPANY_PAGE_CLAIM_MINUTES = 10;

/**
 * Takes the oldest pending requests across users for one worker: FOR UPDATE SKIP LOCKED plus a
 * `claimed_at` lease, so parallel crawl tasks never check the same page at once. Scope `discovery`.
 */
export async function claimCompanyPages(tx: Tx, limit: number): Promise<CompanyPageRow[]> {
  const r = await tx.execute<RawRow>(sql`
    UPDATE company_page_requests SET claimed_at = now()
    WHERE id IN (
      SELECT id FROM company_page_requests
      WHERE state = 'pending'
        AND (claimed_at IS NULL OR claimed_at < now() - make_interval(mins => ${COMPANY_PAGE_CLAIM_MINUTES}))
      ORDER BY created_at ASC, id ASC LIMIT ${limit}
      FOR UPDATE SKIP LOCKED)
    RETURNING ${COLUMNS}`);
  return r.rows.map(toRow);
}

/** Writes the outcome once: a request that is no longer pending is left as it is. */
export async function decideCompanyPage(
  tx: Tx,
  id: string,
  outcome:
    | { readonly state: 'added' | 'exists' }
    | { readonly state: 'rejected'; readonly reason: string },
): Promise<boolean> {
  const reason = outcome.state === 'rejected' ? outcome.reason : null;
  const r = await tx.execute(sql`
    UPDATE company_page_requests
       SET state = ${outcome.state}, reason = ${reason}, decided_at = now()
     WHERE id = ${id} AND state = 'pending'`);
  return (r.rowCount ?? 0) > 0;
}
