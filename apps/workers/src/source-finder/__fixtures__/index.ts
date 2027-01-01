/** Stand-ins for the finder tests (T-971): a fetcher that logs, a fake index, a recorded page. */
import { readFileSync } from 'node:fs';
import {
  COMMON_CRAWL_PATTERNS,
  type Fetcher,
  type FetchResult,
  type FinderBudget,
} from '@autopilot/sources';

export const RECORDED = readFileSync(
  new URL(
    '../../../../../packages/sources/src/finders/__tests__/fixtures/cdx-greenhouse-page-0.ndjson',
    import.meta.url,
  ),
  'utf8',
);
export const FLAGS = JSON.stringify({
  v: 1,
  source: 'remotive',
  access: 'api',
  automatedApply: 'unknown',
  attributionRequired: true,
  rawRetentionDays: 30,
  reviewedAt: '2026-12-01',
});
const COLLINFO = JSON.stringify([{ id: 'CC-MAIN-2026-50' }, { id: 'CC-MAIN-2026-46' }]);

interface Canned {
  readonly status?: number;
  readonly body?: string;
}

export function fake(answer: (url: URL) => Canned | undefined | Promise<Canned | undefined>): {
  fetcher: Fetcher;
  log: string[];
} {
  const log: string[] = [];
  const fetcher: Fetcher = async (req) => {
    log.push(req.url);
    const a = (await answer(new URL(req.url))) ?? { status: 404 };
    const res: FetchResult = {
      status: a.status ?? 200,
      url: req.url,
      notModified: false,
      headers: { 'content-type': 'text/html; charset=utf-8' },
      body: Buffer.from(a.body ?? ''),
      redirects: [],
    };
    return res;
  };
  return { fetcher, log };
}

/** An index whose first pattern has `pages` pages; `page(n)` is the body of page n. */
export function index(
  pages: number,
  page: (n: number) => string,
  onPage?: (n: number) => Promise<void>,
) {
  return fake(async (url) => {
    if (url.host !== 'index.commoncrawl.org') return undefined;
    if (url.pathname === '/collinfo.json') return { body: COLLINFO };
    if (url.searchParams.get('url') !== COMMON_CRAWL_PATTERNS[0]) return { status: 404 };
    if (url.searchParams.get('showNumPages') === 'true') return { body: JSON.stringify({ pages }) };
    const n = Number(url.searchParams.get('page'));
    await onPage?.(n);
    return { body: page(n) };
  });
}

export const pagesAsked = (log: readonly string[]): number[] =>
  log
    .map((u) => new URL(u))
    .filter((u) => u.searchParams.get('url') === COMMON_CRAWL_PATTERNS[0])
    .flatMap((u) => (u.searchParams.has('page') ? [Number(u.searchParams.get('page'))] : []));

export const record = (slug: string): string =>
  `${JSON.stringify({ url: `https://boards.greenhouse.io/${slug}` })}\n`;

export const budget = (over: Partial<FinderBudget>): FinderBudget => ({
  requests: 1000,
  megabytes: 50,
  minutes: 20,
  everyHours: 24,
  ...over,
});
