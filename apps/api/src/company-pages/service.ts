import {
  AppError,
  COMPANY_PAGE_URL_MAX,
  MAX_PENDING_COMPANY_PAGES,
  type CompanyPageList,
  type CompanyPageRequest,
} from '@autopilot/contracts';
import {
  countPendingCompanyPages,
  insertCompanyPage,
  listCompanyPages,
  type CompanyPageRow,
  type Tx,
} from '@autopilot/db';
import { writeAudit } from '@autopilot/observability';
import type { UserTx } from '../deps';
import type { CompanyPagesService } from './types';

const db = (tx: UserTx): Tx => tx as Tx;

/** LinkedIn, Indeed and Glassdoor are never fetched or added (brief, ADR-0011). */
const FORBIDDEN_SITES = /(^|\.)(linkedin|indeed|glassdoor)\.[a-z.]+$/iu;

/**
 * The address the user typed, if it can be a careers page at all: https, a host name, no credentials.
 * Nothing is fetched here; whether the host is reachable, public and allows crawling is for the
 * worker's safe fetcher.
 */
export function checkPageUrl(
  input: string,
): { url: string } | { reason: 'invalid_url' | 'aggregator' } {
  let u: URL;
  try {
    u = new URL(input);
  } catch {
    return { reason: 'invalid_url' };
  }
  if (u.protocol !== 'https:' || u.username !== '' || u.password !== '' || u.hostname === '') {
    return { reason: 'invalid_url' };
  }
  if (FORBIDDEN_SITES.test(u.hostname)) return { reason: 'aggregator' };
  u.hash = '';
  const url = u.href;
  return url.length > COMPANY_PAGE_URL_MAX ? { reason: 'invalid_url' } : { url };
}

const viewOf = (r: CompanyPageRow): CompanyPageRequest => ({
  id: r.id,
  company: r.company,
  url: r.url,
  state: r.state,
  reason: r.reason as CompanyPageRequest['reason'],
  createdAt: r.createdAt.toISOString(),
  decidedAt: r.decidedAt === null ? null : r.decidedAt.toISOString(),
});

/**
 * T-951: a user adds a company careers page. The API only records the request, as the user, in the
 * route's one transaction together with its audit row; it never fetches the page. A worker checks it
 * (private address, robots.txt, a board with at least one job) and writes the outcome.
 */
export function createCompanyPagesService(): CompanyPagesService {
  return {
    async list(tx): Promise<CompanyPageList> {
      return { requests: (await listCompanyPages(db(tx))).map(viewOf) };
    },

    async create(tx, userId, input) {
      const checked = checkPageUrl(input.url);
      const refused = 'reason' in checked ? checked.reason : undefined;
      // A refusal that needs no fetch is stored as already decided: it does not count as waiting.
      if (
        refused === undefined &&
        (await countPendingCompanyPages(db(tx))) >= MAX_PENDING_COMPANY_PAGES
      ) {
        throw new AppError('rate_limited', 'Too many pages are waiting to be checked');
      }
      const row = await insertCompanyPage(db(tx), {
        userId,
        company: input.company,
        // A refused address is stored as typed, capped to the column's limit; it is never fetched.
        url: 'url' in checked ? checked.url : input.url.slice(0, COMPANY_PAGE_URL_MAX),
        ...(refused === undefined ? {} : { refusedBecause: refused }),
      });
      await writeAudit(db(tx), {
        userId,
        actor: `user:${userId}`,
        action: 'company_page.request',
        target: { type: 'company_page', id: row.id },
        reason: 'user_request',
      });
      return viewOf(row);
    },
  };
}
