/**
 * Careers pages users asked to add (T-951). The API only records a request; this checks it on the
 * workers' fetch stack (SSRF guard, robots.txt, the shared per-host budget) and writes the outcome:
 * a board joins the registry only after one listing call returns a job, and a page that is private,
 * forbidden, closed to crawlers or empty is reported to its user with a reason.
 *
 * Runs as a loop of the crawl role (`companyPagesLoop` in the lane loop); several tasks may run it, so each claims its requests with a lease. A request that stays pending for a day (the
 * check keeps failing for a reason of our own) is closed as `unreachable` so the queue never blocks.
 */
import {
  decideCompanyPage,
  claimCompanyPages,
  type CompanyPageRow,
  type DataAccess,
  type Tx,
} from '@autopilot/db';
import type { CompanyPageReason } from '@autopilot/contracts';
import { currentOrigin, writeAudit } from '@autopilot/observability';
import {
  addUserBoard,
  discoveryClient,
  type BoardJobCheck,
  type ConnectorRegistry,
  type DiscoveryRuntime,
} from '@autopilot/sources';
import { dbRegistryStore } from './store.js';

/** How many requests one run takes: each costs a few polite fetches to one host. */
export const COMPANY_PAGES_PER_RUN = 10;
const STALE_MS = 24 * 60 * 60 * 1000;
const PLACEHOLDER_BOARD_ID = '00000000-0000-4000-8000-000000000000';

function sys<T>(data: DataAccess, reason: string, fn: (tx: Tx) => Promise<T>): Promise<T> {
  return data.withSystemTx({ scope: 'discovery', reason, trace: currentOrigin() }, fn);
}

export interface CompanyPagesSummary {
  readonly checked: number;
  readonly added: number;
  readonly exists: number;
  readonly rejected: number;
}

/** One listing call to a board that is not stored yet: does it have a job? */
function jobCheck(registry: ConnectorRegistry, runtime: DiscoveryRuntime): BoardJobCheck {
  return async (board) => {
    const connector = registry.forAts(board.ats);
    if (connector === undefined) return 'unsupported';
    try {
      const listing = await connector.list(
        { id: PLACEHOLDER_BOARD_ID, ats: board.ats, slug: board.slug, url: board.url, etag: null },
        discoveryClient(runtime.fetcher, connector.mode, runtime.robots),
      );
      return listing.postings.length > 0 ? 'jobs' : 'none';
    } catch {
      return 'unreachable';
    }
  };
}

type Decision =
  | { readonly state: 'added' | 'exists' }
  | { readonly state: 'rejected'; readonly reason: CompanyPageReason };

/**
 * Writes a request's outcome and its audit row in one transaction, as the request's owner, so both
 * land under the user's own policies (the discovery scope has no audit grant).
 */
async function record(data: DataAccess, row: CompanyPageRow, decision: Decision): Promise<void> {
  await data.withUserTx(row.userId, async (tx) => {
    if (!(await decideCompanyPage(tx, row.id, decision))) return;
    await writeAudit(tx, {
      userId: row.userId,
      actor: 'system:company_pages',
      action: 'company_page.decided',
      target: { type: 'company_page', id: row.id },
      ...(decision.state === 'rejected' ? { reason: 'policy' as const } : {}),
    });
  });
}

async function check(
  data: DataAccess,
  registry: ConnectorRegistry,
  runtime: DiscoveryRuntime,
  row: CompanyPageRow,
): Promise<'added' | 'exists' | 'rejected'> {
  const outcome = await addUserBoard(
    {
      fetcher: runtime.fetcher,
      robots: runtime.robots,
      store: dbRegistryStore(data),
      hasJobs: jobCheck(registry, runtime),
    },
    { userId: row.userId, company: row.company, url: row.url },
  );
  await record(
    data,
    row,
    outcome.status === 'rejected'
      ? { state: 'rejected', reason: outcome.reason }
      : { state: outcome.status },
  );
  return outcome.status;
}

export async function runCompanyPages(
  data: DataAccess,
  registry: ConnectorRegistry,
  runtime: DiscoveryRuntime,
  now: () => number = Date.now,
): Promise<CompanyPagesSummary> {
  const pending = await sys(data, 'claim company pages', (tx) =>
    claimCompanyPages(tx, COMPANY_PAGES_PER_RUN),
  );
  const tally = { checked: 0, added: 0, exists: 0, rejected: 0 };
  for (const row of pending) {
    tally.checked += 1;
    try {
      tally[await check(data, registry, runtime, row)] += 1;
    } catch {
      // Our own failure (database, bug), not the page's: try again next run, until it is a day old.
      if (now() - row.createdAt.getTime() > STALE_MS) {
        await record(data, row, { state: 'rejected', reason: 'unreachable' });
        tally.rejected += 1;
      }
    }
  }
  return tally;
}
