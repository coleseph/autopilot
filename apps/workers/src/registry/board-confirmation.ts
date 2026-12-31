/**
 * T-894 part 4 (docs/design/T-894.md D2, D6, D7): the worker side of board confirmation. One pass,
 * run as a loop of the crawl role beside the careers pages:
 *  1. staff decisions (`support_board_confirm` and `support_board_unconfirm` set `confirm_pending_at`)
 *     get their jobs moved, by `setBoardConfirmation` or `withdrawBoardConfirmation`;
 *  2. a board somebody added that is not confirmed is checked against the registry's own company
 *     pages (`checkDomainLink`): once when it is added, then every seven days;
 *  3. a board confirmed by `domain_link` is checked again every seven days and loses the
 *     confirmation only when the company's page definitely does not link to it any more (a refusal,
 *     a bot check or an error proves nothing). `staff` and `import` confirmations are never touched;
 *  4. an unconfirmed board that nobody has any more is retired (reason `unclaimed`); adding it again
 *     revives it. No job is deleted.
 * Boards staff withdrew (`confirm_blocked_at`) are skipped by every check.
 */
import {
  setBoardConfirmation,
  withdrawBoardConfirmation,
  type DataAccess,
  type Tx,
} from '@autopilot/db';
import { sql } from 'drizzle-orm';
import { currentOrigin } from '@autopilot/observability';
import {
  boardCompanyName,
  checkDomainLink,
  normalizeCompanyName,
  type DiscoveryRuntime,
  type DomainLinkCompany,
  type DomainLinkRefusal,
} from '@autopilot/sources';

const CHECK_EVERY_DAYS = 7;
const PER_RUN = 5;
const STAFF_PER_RUN = 20;
/** A refusal that says the company's page does not link here (a bot check or an error says nothing). */
const DEFINITE: ReadonlySet<DomainLinkRefusal> = new Set([
  'no_company',
  'no_link',
  'foreign_domain',
  'too_many_boards',
]);

interface BoardConfirmationSummary {
  readonly applied: number;
  readonly checked: number;
  readonly confirmed: number;
  readonly withdrawn: number;
  readonly retired: number;
  /** Staff decisions that threw; they stay pending and are tried again. */
  readonly failed: number;
}

interface Due {
  readonly id: string;
  readonly ats: string;
  readonly slug: string;
  readonly companyId: string | null;
  readonly via: string | null;
}

function sys<T>(data: DataAccess, reason: string, fn: (tx: Tx) => Promise<T>): Promise<T> {
  return data.withSystemTx({ scope: 'discovery', reason, trace: currentOrigin() }, fn);
}

async function withdraw(tx: Tx, id: string, slug: string, byStaff: boolean): Promise<void> {
  const company = boardCompanyName({ slug });
  await withdrawBoardConfirmation(tx, id, {
    company,
    normalizedName: normalizeCompanyName(company),
    blockedByStaff: byStaff,
  });
}

/**
 * Staff decisions. The row is locked and read again inside the applying transaction (W3 on #985): a
 * decision made after the first read wins, and a board no longer pending is left alone. One board
 * that fails is counted and the pass goes on.
 */
async function applyStaffDecisions(data: DataAccess): Promise<{ applied: number; failed: number }> {
  const rows = await sys(data, 'staff board decisions', (tx) =>
    tx
      .execute<{ id: string }>(
        sql`SELECT id FROM company_boards
             WHERE confirm_pending_at IS NOT NULL ORDER BY confirm_pending_at LIMIT ${STAFF_PER_RUN}`,
      )
      .then((r) => r.rows),
  );
  let applied = 0;
  let failed = 0;
  for (const b of rows) {
    try {
      const done = await sys(data, 'apply a staff board decision', async (tx) => {
        const now = await tx.execute<{
          slug: string;
          company_id: string | null;
          confirm_company_id: string | null;
          confirmed_via: string | null;
        }>(
          sql`SELECT slug, company_id, confirm_company_id, confirmed_via FROM company_boards
               WHERE id = ${b.id} AND confirm_pending_at IS NOT NULL FOR UPDATE`,
        );
        const row = now.rows[0];
        if (row === undefined) return false;
        if (row.confirmed_via === 'staff')
          await setBoardConfirmation(tx, b.id, 'staff', row.confirm_company_id ?? row.company_id);
        else await withdraw(tx, b.id, row.slug, true);
        return true;
      });
      if (done) applied += 1;
    } catch {
      failed += 1;
    }
  }
  return { applied, failed };
}

async function dueBoards(data: DataAccess): Promise<Due[]> {
  return sys(data, 'boards due for the domain check', (tx) =>
    tx
      .execute<{
        id: string;
        ats: string;
        slug: string;
        company_id: string | null;
        confirmed_via: string | null;
      }>(
        sql`SELECT b.id, b.ats, b.slug, b.company_id, b.confirmed_via FROM company_boards b
             WHERE b.retired_at IS NULL AND b.confirm_blocked_at IS NULL AND b.confirm_pending_at IS NULL
               AND (b.confirm_checked_at IS NULL
                    OR b.confirm_checked_at < now() - make_interval(days => ${CHECK_EVERY_DAYS}))
               AND ((b.confirmed_via IS NULL AND EXISTS (SELECT 1 FROM user_boards u WHERE u.board_id = b.id))
                    OR b.confirmed_via = 'domain_link')
             ORDER BY b.confirm_checked_at NULLS FIRST, b.id LIMIT ${PER_RUN}`,
      )
      .then((r) =>
        r.rows.map((x) => ({
          id: x.id,
          ats: x.ats,
          slug: x.slug,
          companyId: x.company_id,
          via: x.confirmed_via,
        })),
      ),
  );
}

/** Registry companies with a domain whose name could be this board's (the check decides). */
async function candidates(data: DataAccess, slug: string): Promise<DomainLinkCompany[]> {
  const key = slug
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]/gu, '');
  if (key === '') return [];
  return sys(data, 'companies a board may belong to', (tx) =>
    tx
      .execute<{ id: string; domain: string; normalized_name: string }>(
        sql`SELECT id, domain, normalized_name FROM companies
             WHERE domain IS NOT NULL AND domain <> ''
               AND regexp_replace(lower(normalized_name), '[^[:alnum:]]', '', 'g') = ${key}
             ORDER BY created_at LIMIT 10`,
      )
      .then((r) =>
        r.rows.map((c) => ({ id: c.id, domain: c.domain, normalizedName: c.normalized_name })),
      ),
  );
}

async function stamp(tx: Tx, id: string): Promise<void> {
  await tx.execute(sql`UPDATE company_boards SET confirm_checked_at = now() WHERE id = ${id}`);
}

async function checkOne(
  data: DataAccess,
  runtime: DiscoveryRuntime,
  b: Due,
): Promise<'confirmed' | 'withdrawn' | 'kept'> {
  const result = await checkDomainLink(
    { fetcher: runtime.fetcher, robots: runtime.robots },
    { board: { ats: b.ats, slug: b.slug }, companies: await candidates(data, b.slug) },
  );
  return sys(data, 'apply a domain check', async (tx) => {
    // The board may have changed while the pages were fetched: staff come first.
    const now = await tx.execute<{ blocked: boolean; via: string | null }>(
      sql`SELECT confirm_blocked_at IS NOT NULL OR confirm_pending_at IS NOT NULL AS blocked,
                 confirmed_via AS via FROM company_boards WHERE id = ${b.id} FOR UPDATE`,
    );
    const row = now.rows[0];
    if (row === undefined || row.blocked || row.via !== b.via) return 'kept';
    if (b.via === null && result.kind === 'confirmed') {
      const done = await setBoardConfirmation(tx, b.id, 'domain_link', result.companyId);
      await stamp(tx, b.id);
      return done === 'confirmed' ? 'confirmed' : 'kept';
    }
    if (b.via === 'domain_link' && result.kind === 'not_confirmed' && DEFINITE.has(result.reason)) {
      await withdraw(tx, b.id, b.slug, false);
      await stamp(tx, b.id);
      return 'withdrawn';
    }
    await stamp(tx, b.id);
    return 'kept';
  });
}

/** D6: an unconfirmed board nobody has added any more, a week after it was last looked at. */
async function retireUnclaimed(data: DataAccess): Promise<number> {
  return sys(data, 'retire unclaimed boards', async (tx) => {
    const r = await tx.execute<{ id: string }>(sql`
      UPDATE company_boards b SET retired_at = now(), retired_reason = 'unclaimed'
       WHERE b.retired_at IS NULL AND b.confirmed_via IS NULL AND b.discovered_via = 'user'
         AND b.created_at < now() - make_interval(days => ${CHECK_EVERY_DAYS})
         AND NOT EXISTS (SELECT 1 FROM user_boards u WHERE u.board_id = b.id)
      RETURNING b.id`);
    return r.rows.length;
  });
}

export async function runBoardConfirmation(
  data: DataAccess,
  runtime: DiscoveryRuntime,
): Promise<BoardConfirmationSummary> {
  const { applied, failed } = await applyStaffDecisions(data);
  let confirmed = 0;
  let withdrawn = 0;
  const due = await dueBoards(data);
  for (const b of due) {
    try {
      const r = await checkOne(data, runtime, b);
      if (r === 'confirmed') confirmed += 1;
      if (r === 'withdrawn') withdrawn += 1;
    } catch {
      // Our own failure: the board stays due and is tried again next run.
    }
  }
  const retired = await retireUnclaimed(data);
  return { applied, checked: due.length, confirmed, withdrawn, retired, failed };
}
