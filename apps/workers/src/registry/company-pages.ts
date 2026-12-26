/**
 * Careers pages users asked to add (T-951). The API only records a request; this checks it on the
 * workers' fetch stack (SSRF guard, robots.txt, the shared per-host budget) and writes the outcome:
 * a board joins the registry only after one listing call returns a job, and a page that is private,
 * forbidden, closed to crawlers or empty is reported to its user with a reason.
 *
 * Runs with the discovery tick (`discovery.crawl`). A request that stays pending for a day (the
 * check keeps failing for a reason of our own) is closed as `unreachable` so the queue never blocks.
 */
import {
  decideCompanyPage,
  pendingCompanyPages,
  type CompanyPageRow,
  type DataAccess,
  type Tx,
} from '@autopilot/db';
import { currentOrigin, writeAudit } from '@autopilot/observability';
import {
  addUserBoard,
  discoveryClient,
  type BoardJobCheck,
  type ConnectorRegistry,
  type DiscoveryRuntime,
} from '@autopilot/sources';
import { dbRegistryStore } from './index.js';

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
    if (connector === undefined) return 'none';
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
  // As the request's owner, so the outcome and its audit row land in one transaction under the
  // user's own policies (the discovery scope has no audit grant).
  await data.withUserTx(row.userId, async (tx) => {
    const decision =
      outcome.status === 'rejected'
        ? ({ state: 'rejected', reason: outcome.reason } as const)
        : ({ state: outcome.status } as const);
    if (!(await decideCompanyPage(tx, row.id, decision))) return;
    await writeAudit(tx, {
      userId: row.userId,
      actor: 'system:company_pages',
      action: 'company_page.decide',
      target: { type: 'company_page', id: row.id },
      ...(decision.state === 'rejected' ? { reason: 'policy' as const } : {}),
    });
  });
  return outcome.status;
}

export async function runCompanyPages(
  data: DataAccess,
  registry: ConnectorRegistry,
  runtime: DiscoveryRuntime,
  now: () => number = Date.now,
): Promise<CompanyPagesSummary> {
  const pending = await sys(data, 'claim company pages', (tx) =>
    pendingCompanyPages(tx, COMPANY_PAGES_PER_RUN),
  );
  const tally = { checked: 0, added: 0, exists: 0, rejected: 0 };
  for (const row of pending) {
    tally.checked += 1;
    try {
      tally[await check(data, registry, runtime, row)] += 1;
    } catch {
      // Our own failure (database, bug), not the page's: try again next run, until it is a day old.
      if (now() - row.createdAt.getTime() > STALE_MS) {
        await sys(data, 'close stale company page', (tx) =>
          decideCompanyPage(tx, row.id, { state: 'rejected', reason: 'unreachable' }),
        );
        tally.rejected += 1;
      }
    }
  }
  return tally;
}
