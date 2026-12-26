import {
  AppError,
  COMPANY_PAGE_URL_MAX,
  MAX_COMPANY_PAGES,
  MAX_PENDING_COMPANY_PAGES,
  type CompanyPageList,
  type CompanyPageRequest,
} from '@autopilot/contracts';
import {
  countActiveCompanyPages,
  countPendingCompanyPages,
  insertCompanyPage,
  listCompanyPages,
  lockCompanyPages,
  type CompanyPageRow,
  type Tx,
} from '@autopilot/db';
import { randomUUID } from 'node:crypto';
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
  u.search = '';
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
      // A refusal that needs no fetch is answered at once and stored nowhere, so a user cannot grow
      // the table with refused addresses; the route's rate class and its audit row bound the rest.
      if ('reason' in checked) {
        const now = new Date();
        const id = randomUUID();
        await writeAudit(db(tx), {
          userId,
          actor: `user:${userId}`,
          action: 'company_page.request',
          target: { type: 'company_page', id },
          reason: 'policy',
        });
        return {
          id,
          company: input.company,
          url: '',
          state: 'rejected',
          reason: checked.reason,
          createdAt: now.toISOString(),
          decidedAt: now.toISOString(),
        };
      }
      // One user's requests are counted one at a time, so parallel posts cannot overshoot.
      await lockCompanyPages(db(tx), userId);
      if ((await countPendingCompanyPages(db(tx))) >= MAX_PENDING_COMPANY_PAGES)
        throw new AppError('rate_limited', 'Too many pages are waiting to be checked');
      if ((await countActiveCompanyPages(db(tx))) >= MAX_COMPANY_PAGES)
        throw new AppError('rate_limited', 'You have added as many pages as you can');
      const row = await insertCompanyPage(db(tx), {
        userId,
        company: input.company,
        url: checked.url,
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
