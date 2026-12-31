/**
 * Links employers paste (T-967 part 2, docs/design/T-967.md D2 to D4). The API only stores a link; this
 * reads it on the workers' fetch stack (SSRF guard, robots.txt, the shared per-host budget), asks the
 * database whether the board belongs to the organisation BEFORE anything is written, and records the
 * result. A refused link leaves no company_boards row and no crawl demand (W2 on #963).
 *
 * Only a board that is already stored and confirmed can be listed for an organisation. A board the crawl
 * does not know yet waits for T-894's confirmation, so it ends `failed` with `board_not_stored` and the
 * employer is told to try again after the board is found.
 */
import {
  claimLinkRequests,
  linkAuthorize,
  linkDecide,
  type DataAccess,
  type LinkDecision,
  type LinkRequestRow,
  type Tx,
} from '@autopilot/db';
import { currentOrigin } from '@autopilot/observability';
import {
  boardFromUrl,
  discoverFromPage,
  discoveryClient,
  resolveJobUrl,
  type ConnectorRegistry,
  type DiscoveryRuntime,
} from '@autopilot/sources';

export const EMPLOYER_LINKS_PER_RUN = 5;
const PLACEHOLDER_BOARD_ID = '00000000-0000-4000-8000-000000000000';

function sys<T>(data: DataAccess, reason: string, fn: (tx: Tx) => Promise<T>): Promise<T> {
  return data.withSystemTx({ scope: 'employer_link', reason, trace: currentOrigin() }, fn);
}

export interface EmployerLinksSummary {
  readonly checked: number;
  readonly listed: number;
  readonly refused: number;
  readonly failed: number;
}

interface Found {
  readonly ats: string;
  readonly slug: string;
  readonly url: string;
  readonly host: string;
}

/** The board a link points at, without writing anything. */
async function read(
  runtime: DiscoveryRuntime,
  url: string,
): Promise<Found | { readonly code: string }> {
  const resolved = resolveJobUrl(url);
  if (resolved.kind === 'aggregator') return { code: 'aggregator' };
  if (resolved.kind === 'invalid') return { code: 'invalid_url' };
  const host = new URL(url).hostname.toLowerCase();
  const direct = boardFromUrl(url);
  if (direct) return { ats: direct.ats, slug: direct.slug, url: direct.boardUrl, host };
  const page = await discoverFromPage({ fetcher: runtime.fetcher, robots: runtime.robots }, url);
  if (page.kind === 'forbidden') return { code: 'aggregator' };
  if (page.kind === 'disallowed') return { code: 'robots' };
  if (page.kind === 'unreachable') return { code: 'unreachable' };
  if (page.kind === 'not_html') return { code: 'not_a_board' };
  const linked = page.boards[0];
  if (linked) return { ats: linked.ats, slug: linked.slug, url: linked.boardUrl, host };
  if (page.jobPostingCount > 0) return { ats: 'jsonld', slug: host, url: new URL(url).href, host };
  return { code: 'not_a_board' };
}

/** One listing call: how many jobs does the board show right now? */
async function countJobs(
  registry: ConnectorRegistry,
  runtime: DiscoveryRuntime,
  b: Found,
): Promise<number | 'unsupported' | 'unreachable'> {
  const connector = registry.forAts(b.ats);
  if (connector === undefined) return 'unsupported';
  try {
    const listing = await connector.list(
      { id: PLACEHOLDER_BOARD_ID, ats: b.ats, slug: b.slug, url: b.url, etag: null },
      discoveryClient(runtime.fetcher, connector.mode, runtime.robots),
    );
    return listing.postings.length;
  } catch {
    return 'unreachable';
  }
}

async function decide(
  registry: ConnectorRegistry,
  runtime: DiscoveryRuntime,
  data: DataAccess,
  row: LinkRequestRow,
): Promise<LinkDecision> {
  const found = await read(runtime, row.url);
  if ('code' in found) return { status: 'failed', code: found.code };
  const allowed = await sys(data, 'authorise a pasted link', (tx) =>
    linkAuthorize(tx, { orgId: row.orgId, ats: found.ats, slug: found.slug, host: found.host }),
  );
  if (!allowed) return { status: 'refused', code: 'not_your_domain' };
  // A page's own markup is authorised, but this part never adds a board: that waits for T-894's confirmation.
  if (found.ats === 'jsonld') return { status: 'failed', code: 'board_not_stored' };
  const jobs = await countJobs(registry, runtime, found);
  if (jobs === 'unsupported' || jobs === 'unreachable') return { status: 'failed', code: jobs };
  if (jobs === 0) return { status: 'failed', code: 'no_jobs' };
  return { status: 'listed', ats: found.ats, slug: found.slug, jobs };
}

export async function runEmployerLinks(
  data: DataAccess,
  registry: ConnectorRegistry,
  runtime: DiscoveryRuntime,
): Promise<EmployerLinksSummary> {
  const rows = await sys(data, 'claim pasted links', (tx) =>
    claimLinkRequests(tx, EMPLOYER_LINKS_PER_RUN),
  );
  const tally = { checked: 0, listed: 0, refused: 0, failed: 0 };
  for (const row of rows) {
    tally.checked += 1;
    let result: LinkDecision;
    try {
      result = await decide(registry, runtime, data, row);
    } catch {
      result = { status: 'failed', code: 'unreachable' };
    }
    let stored = await sys(data, 'record a pasted link', (tx) => linkDecide(tx, row.id, result));
    if (!stored && result.status === 'listed') {
      // The board is authorised but not stored: the crawl has not found it yet.
      result = { status: 'failed', code: 'board_not_stored' };
      stored = await sys(data, 'record a pasted link', (tx) => linkDecide(tx, row.id, result));
    }
    if (stored) tally[result.status] += 1;
  }
  return tally;
}
