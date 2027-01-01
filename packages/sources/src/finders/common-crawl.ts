/**
 * The index finder (T-971 D3): reads Common Crawl's public URL index for the address patterns of
 * the hiring systems and proposes every board it names. It asks only `index.commoncrawl.org`, reads
 * only the `url` field of each record, and never fetches a WARC record or any page the index lists.
 *
 * One step is one request. The cursor says which crawl, pattern and page comes next, so a run that
 * stops at a limit resumes at the next page (AC 3). Only the newest crawl is read, once: a newer
 * crawl id restarts the patterns, and an older crawl is never read.
 */
import type { Fetcher } from '../core/fetcher.js';
import { sourceOf } from '../registry/identity.js';
import { COMMON_CRAWL_HOST } from './budgets.js';
import type { FinderProposal, FinderStep } from './types.js';

/** One index query per address pattern of D1 that a crawl of the public web can contain. */
export const COMMON_CRAWL_PATTERNS: readonly string[] = Object.freeze([
  'boards.greenhouse.io/*',
  'job-boards.greenhouse.io/*',
  'jobs.lever.co/*',
  'jobs.ashbyhq.com/*',
  'jobs.smartrecruiters.com/*',
  'careers.smartrecruiters.com/*',
  'apply.workable.com/*',
  '*.recruitee.com',
]);

export interface CommonCrawlCursor {
  /** The crawl being read, such as `CC-MAIN-2026-50`. */
  readonly crawl: string;
  /** Index into COMMON_CRAWL_PATTERNS. */
  readonly pattern: number;
  /** The next page of that pattern, from 0. */
  readonly page: number;
  /** How many pages the pattern has; null until asked. */
  readonly pages: number | null;
  /** Every pattern of this crawl has been read. */
  readonly done: boolean;
}

const CRAWL_ID = /^CC-MAIN-\d{4}-\d{2}$/;
/** Lines of one index page we look at; a page is a few thousand records. */
const MAX_RECORDS = 50_000;
const MAX_PAGES = 100_000;

/** Thrown when the index answers in a way the finder does not read on from. The cursor stays. */
export class IndexUnavailable extends Error {
  constructor(readonly status: number) {
    super(`the URL index answered ${String(status)}`);
    this.name = 'IndexUnavailable';
  }
}

export function isCommonCrawlCursor(value: unknown): value is CommonCrawlCursor {
  if (typeof value !== 'object' || value === null) return false;
  const c = value as Record<string, unknown>;
  return (
    typeof c['crawl'] === 'string' &&
    CRAWL_ID.test(c['crawl']) &&
    Number.isInteger(c['pattern']) &&
    Number.isInteger(c['page']) &&
    (c['pages'] === null || Number.isInteger(c['pages'])) &&
    typeof c['done'] === 'boolean'
  );
}

function indexUrl(crawl: string, pattern: string, params: Record<string, string>): string {
  const q = new URLSearchParams({ url: pattern, output: 'json', ...params });
  return `https://${COMMON_CRAWL_HOST}/${crawl}-index?${q.toString()}`;
}

/** The newest crawl's id, from the index's own list of crawls (newest first). */
export async function newestCrawl(fetcher: Fetcher, signal?: AbortSignal): Promise<string> {
  const res = await fetcher(
    { url: `https://${COMMON_CRAWL_HOST}/collinfo.json`, accept: 'application/json' },
    signal,
  );
  if (res.status !== 200) throw new IndexUnavailable(res.status);
  let list: unknown;
  try {
    list = JSON.parse(res.body.toString('utf8'));
  } catch {
    throw new IndexUnavailable(res.status);
  }
  const first: unknown = Array.isArray(list) ? list[0] : undefined;
  const id =
    typeof first === 'object' && first !== null ? (first as Record<string, unknown>)['id'] : null;
  if (typeof id !== 'string' || !CRAWL_ID.test(id)) throw new IndexUnavailable(res.status);
  return id;
}

/** Where a run starts: after the stored cursor, or at the top of a crawl newer than it. */
export function startCursor(stored: unknown, newest: string): CommonCrawlCursor {
  if (isCommonCrawlCursor(stored) && stored.crawl === newest) return stored;
  return { crawl: newest, pattern: 0, page: 0, pages: null, done: false };
}

function nextPattern(c: CommonCrawlCursor): CommonCrawlCursor {
  const pattern = c.pattern + 1;
  return { ...c, pattern, page: 0, pages: null, done: pattern >= COMMON_CRAWL_PATTERNS.length };
}

/** The boards one index page names. Each record is one JSON object on a line; only `url` is read. */
export function proposalsOfIndexPage(body: string, evidenceUrl: string): FinderProposal[] {
  const out: FinderProposal[] = [];
  let from = 0;
  for (let n = 0; n < MAX_RECORDS && from < body.length; n += 1) {
    const end = body.indexOf('\n', from);
    const line = body.slice(from, end === -1 ? body.length : end).trim();
    from = end === -1 ? body.length : end + 1;
    if (line === '') continue;
    let url: unknown;
    try {
      url = (JSON.parse(line) as Record<string, unknown> | null)?.['url'];
    } catch {
      continue;
    }
    if (typeof url !== 'string') continue;
    const source = sourceOf(url);
    // The patterns ask for hiring-system hosts; anything else on a page is not proposed from here.
    if (source?.kind !== 'ats') continue;
    out.push({ source, evidenceUrl, companyHint: source.slug });
  }
  return out;
}

/** One request against the index: the page count of a pattern, or one page of it. */
export async function commonCrawlStep(
  fetcher: Fetcher,
  cursor: CommonCrawlCursor,
  signal?: AbortSignal,
): Promise<FinderStep<CommonCrawlCursor>> {
  const pattern = COMMON_CRAWL_PATTERNS[cursor.pattern];
  if (cursor.done || pattern === undefined) {
    return { proposals: [], cursor: { ...cursor, done: true }, done: true };
  }
  if (cursor.pages === null) {
    const res = await fetcher(
      {
        url: indexUrl(cursor.crawl, pattern, { showNumPages: 'true' }),
        accept: 'application/json',
      },
      signal,
    );
    // The index answers 404 for a pattern with no captures.
    if (res.status === 404) return step([], nextPattern(cursor));
    if (res.status !== 200) throw new IndexUnavailable(res.status);
    let pages: unknown;
    try {
      pages = (JSON.parse(res.body.toString('utf8')) as Record<string, unknown> | null)?.['pages'];
    } catch {
      throw new IndexUnavailable(res.status);
    }
    if (typeof pages !== 'number' || !Number.isInteger(pages) || pages < 0 || pages > MAX_PAGES) {
      throw new IndexUnavailable(res.status);
    }
    return step([], pages === 0 ? nextPattern(cursor) : { ...cursor, pages });
  }
  const url = indexUrl(cursor.crawl, pattern, { fl: 'url', page: String(cursor.page) });
  const res = await fetcher({ url, accept: 'application/json' }, signal);
  if (res.status !== 200 && res.status !== 404) throw new IndexUnavailable(res.status);
  const proposals = res.status === 200 ? proposalsOfIndexPage(res.body.toString('utf8'), url) : [];
  const page = cursor.page + 1;
  return step(proposals, page >= cursor.pages ? nextPattern(cursor) : { ...cursor, page });
}

function step(
  proposals: readonly FinderProposal[],
  cursor: CommonCrawlCursor,
): FinderStep<CommonCrawlCursor> {
  return { proposals, cursor, done: cursor.done };
}
