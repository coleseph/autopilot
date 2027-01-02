/**
 * The crawler policy as data (T-714 §2.1, §6.3; docs/policies/crawler-policy.md). These are the
 * per-host limits we promise, shared by every worker through SharedHostLimiter. A test pins this
 * file to the policy document, so neither can change alone.
 *
 * - ATS public APIs: 2 requests a second and 6,000 an hour, across all workers.
 * - Per-company and career-page hosts: 1 request every 2 seconds and 600 an hour.
 * - Retry-After always wins (host-budget.ts); a stricter robots.txt Crawl-delay wins (`budgetFor`);
 *   disallowed paths are never fetched (robots.ts).
 * - An override may only lower a limit, never raise it.
 */
import type { HostBudget } from './host-budget.js';

export type HostClass = 'ats_api' | 'company';

export interface HostClassPolicy extends HostBudget {
  /** In-process concurrency per worker (the local HostLimiter). */
  readonly inFlightPerWorker: number;
}

export interface CrawlPolicy {
  readonly classes: Readonly<Record<HostClass, HostClassPolicy>>;
  /** Hosts in the ATS API class; every other host is a per-company host. */
  readonly atsApiHosts: readonly string[];
  /** Per-host overrides. Each may only lower its class's limits (checked at load). */
  readonly overrides: Readonly<Record<string, HostBudget>>;
}

export const CRAWL_POLICY: CrawlPolicy = Object.freeze({
  classes: Object.freeze({
    ats_api: Object.freeze({ windowMs: 1_000, perWindow: 2, perHour: 6_000, inFlightPerWorker: 2 }),
    company: Object.freeze({ windowMs: 2_000, perWindow: 1, perHour: 600, inFlightPerWorker: 1 }),
  }),
  atsApiHosts: Object.freeze([
    'boards-api.greenhouse.io',
    'api.lever.co',
    'api.eu.lever.co',
    'api.ashbyhq.com',
    'api.smartrecruiters.com',
    'apply.workable.com',
  ]),
  overrides: Object.freeze({
    // T-971 D3: Common Crawl's URL index, asked only by the index finder. Half the company cap.
    'index.commoncrawl.org': Object.freeze({ windowMs: 2_000, perWindow: 1, perHour: 300 }),
  }),
});

/** Longest robots.txt Crawl-delay we honour; a longer one is treated as this (one request an hour). */
export const MAX_CRAWL_DELAY_MS = 3_600_000;

export function hostClass(host: string, policy: CrawlPolicy = CRAWL_POLICY): HostClass {
  return policy.atsApiHosts.includes(host.toLowerCase()) ? 'ats_api' : 'company';
}

/** Requests a second a budget allows on average, for comparing two budgets. */
function ratePerMs(b: HostBudget): number {
  return b.perWindow / b.windowMs;
}

/** Throws when an override would raise any limit of its host's class. */
export function assertOverridesOnlyLower(policy: CrawlPolicy = CRAWL_POLICY): void {
  for (const [host, o] of Object.entries(policy.overrides)) {
    const base = policy.classes[hostClass(host, policy)];
    if (
      ratePerMs(o) > ratePerMs(base) ||
      o.perHour > base.perHour ||
      o.perWindow > base.perWindow
    ) {
      throw new Error(`crawl policy override for ${host} raises a limit`);
    }
  }
}

/**
 * The shared budget for a host: its class, lowered by any override, and lowered again to one
 * request per Crawl-delay when robots.txt asks for a slower rate than the policy allows.
 */
export function budgetFor(
  host: string,
  crawlDelayMs?: number,
  policy: CrawlPolicy = CRAWL_POLICY,
): HostBudget {
  const h = host.toLowerCase();
  const cls = policy.classes[hostClass(h, policy)];
  const base: HostBudget = policy.overrides[h] ?? {
    windowMs: cls.windowMs,
    perWindow: cls.perWindow,
    perHour: cls.perHour,
  };
  if (crawlDelayMs === undefined || !(crawlDelayMs > 0)) return base;
  const delay = Math.min(Math.ceil(crawlDelayMs), MAX_CRAWL_DELAY_MS);
  if (1 / delay >= ratePerMs(base)) return base;
  return {
    windowMs: delay,
    perWindow: 1,
    perHour: Math.min(base.perHour, Math.floor(3_600_000 / delay)),
  };
}

/** The name robots.txt rules are matched against, and the first part of the User-Agent. */
export const CRAWLER_PRODUCT_TOKEN = 'AutopilotBot';

/**
 * The crawler's User-Agent: the product token and a contact page on the product's own domain.
 * Never an email address (T-714 review condition 3).
 */
export function crawlerUserAgent(webOrigin: string, version = '1.0'): string {
  const origin = new URL(webOrigin);
  if (origin.protocol !== 'https:' && origin.hostname !== 'localhost') {
    throw new Error('the crawler contact page must be https');
  }
  return `${CRAWLER_PRODUCT_TOKEN}/${version} (+${new URL('/bot', origin).href})`;
}
