/**
 * The only thing outreach fetches (T-604 sections 4.2, 5 and 11): up to seven fixed paths on a
 * prospect company's own domain, through the T-301 safe fetcher. The fetcher itself refuses any
 * host outside the run's company domains on the first request and on every redirect hop (so a
 * page cannot send the crawl to LinkedIn, GitHub or anywhere else), robots.txt is honoured, hosts
 * are paced two seconds apart, and a whole run stops at 30 requests. Page text is parsed and
 * dropped; only the extracted candidates leave this module.
 */
import {
  createDiscoveryRuntime,
  FetchPolicyError,
  RobotsCache,
  systemClock,
  type Clock,
  type Resolver,
  type Transport,
} from '@autopilot/sources';
import type { ContactCandidate } from '../rank.js';
import { allowedHostsFor, isDeniedHost, normalizeCompanyDomain } from './deny.js';
import { extractCandidates } from './extract.js';

/** Fixed order, from most to least likely to list people. */
export const OUTREACH_PATHS: readonly string[] = [
  '/about',
  '/team',
  '/about-us',
  '/company',
  '/people',
  '/careers',
  '/contact',
];
export const MAX_FETCHES_PER_RUN = 30;
export const OUTREACH_HOST_INTERVAL_MS = 2_000;
const PAGE_MAX_BYTES = 1_048_576;

export type CrawlStop = 'domain_not_allowed' | 'fetch_cap' | null;

export interface CrawlResult {
  readonly domain: string;
  readonly candidates: readonly ContactCandidate[];
  readonly pagesRead: number;
  /** Requests refused by policy or robots, and fetch errors, by code. Counts only, no text. */
  readonly refused: Readonly<Record<string, number>>;
  readonly stopped: CrawlStop;
}

export interface OutreachCrawlerOptions {
  /** `Name/1.0 (+https://contact-page)`: the T-301 honest user agent. */
  readonly userAgent: string;
  /** Company domains this run may reach (`companies.domain`); anything else is refused. */
  readonly domains: readonly string[];
  readonly transport?: Transport;
  readonly resolve?: Resolver;
  readonly clock?: Clock;
  readonly maxFetches?: number;
}

export interface OutreachCrawler {
  crawl(domain: string): Promise<CrawlResult>;
  /** Requests attempted so far in this run, robots.txt included. */
  fetchCount(): number;
}

class FetchBudgetExceeded extends Error {}

export function createOutreachCrawler(options: OutreachCrawlerOptions): OutreachCrawler {
  const allowed = new Set<string>();
  for (const raw of options.domains) {
    const d = normalizeCompanyDomain(raw);
    if (d !== null) for (const h of allowedHostsFor(d)) allowed.add(h);
  }
  const maxFetches = Math.min(options.maxFetches ?? MAX_FETCHES_PER_RUN, MAX_FETCHES_PER_RUN);
  let count = 0;

  const runtime = createDiscoveryRuntime({
    userAgent: options.userAgent,
    ...(options.transport === undefined ? {} : { transport: options.transport }),
    ...(options.resolve === undefined ? {} : { resolve: options.resolve }),
    ...(options.clock === undefined ? {} : { clock: options.clock }),
    limits: { maxBytes: PAGE_MAX_BYTES, maxWireBytes: PAGE_MAX_BYTES },
    hostPolicy: { maxConcurrent: 1, minIntervalMs: OUTREACH_HOST_INTERVAL_MS },
    // The transport-level rule: the deny list and the run's own domains, on every hop.
    allowHost: (host) => !isDeniedHost(host) && allowed.has(host),
  });
  const fetcher: typeof runtime.fetcher = (req, signal) => {
    if (count >= maxFetches) return Promise.reject(new FetchBudgetExceeded());
    count += 1;
    return runtime.fetcher(req, signal);
  };

  // robots.txt goes through the same counting fetcher, so the run cap covers it too.
  const robots = new RobotsCache(
    fetcher,
    options.userAgent.split('/')[0] ?? options.userAgent,
    options.clock ?? systemClock,
  );

  return {
    fetchCount: () => count,
    async crawl(rawDomain) {
      const domain = normalizeCompanyDomain(rawDomain);
      const refused: Record<string, number> = {};
      const bump = (code: string): void => {
        refused[code] = (refused[code] ?? 0) + 1;
      };
      if (domain === null || !allowed.has(domain)) {
        return {
          domain: rawDomain,
          candidates: [],
          pagesRead: 0,
          refused,
          stopped: 'domain_not_allowed',
        };
      }
      const candidates: ContactCandidate[] = [];
      let pagesRead = 0;
      for (const path of OUTREACH_PATHS) {
        const url = new URL(`https://${domain}${path}`);
        try {
          if (!(await robots.isAllowed(url))) {
            bump('robots_disallowed');
            continue;
          }
          const res = await fetcher({ url: url.href, accept: 'text/html' });
          if (res.status !== 200) {
            bump(`status_${String(res.status)}`);
            continue;
          }
          if (!(res.headers['content-type'] ?? '').toLowerCase().includes('text/html')) {
            bump('not_html');
            continue;
          }
          pagesRead += 1;
          candidates.push(...extractCandidates(res.body.toString('utf8'), domain, res.url));
        } catch (err) {
          if (err instanceof FetchBudgetExceeded) {
            return { domain, candidates, pagesRead, refused, stopped: 'fetch_cap' };
          }
          bump(err instanceof FetchPolicyError ? err.code : 'fetch_error');
        }
      }
      return { domain, candidates, pagesRead, refused, stopped: null };
    },
  };
}
