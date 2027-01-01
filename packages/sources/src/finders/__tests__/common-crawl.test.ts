import { describe, expect, it } from 'vitest';
import {
  COMMON_CRAWL_PATTERNS,
  commonCrawlStep,
  IndexUnavailable,
  isCommonCrawlCursor,
  newestCrawl,
  proposalsOfIndexPage,
  startCursor,
  type CommonCrawlCursor,
} from '../common-crawl.js';
import { fakeFetcher, fixture } from './testing.js';

const PAGE = fixture('cdx-greenhouse-page-0.ndjson');
const AT = 'https://index.commoncrawl.org/CC-MAIN-2026-50-index?url=x&page=0';

describe('the index finder reads a recorded index page (T-971 AC 1)', () => {
  it('names each board once per address form, with the same key for every form', () => {
    const keys = proposalsOfIndexPage(PAGE, AT).map((p) => p.source.key);
    expect(keys).toEqual([
      'ats:greenhouse:acme',
      'ats:greenhouse:acme',
      'ats:greenhouse:acme',
      'ats:greenhouse:acme',
      'ats:ashby:Orbit',
      'ats:ashby:orbit',
    ]);
  });

  it('proposes nothing for LinkedIn, a link hidden in one, plain http, a host root or a careers site', () => {
    const urls = proposalsOfIndexPage(PAGE, AT).map((p) => p.source.url);
    expect(urls.some((u) => u.includes('linkedin') || u.includes('hidden'))).toBe(false);
    expect(new Set(urls)).toEqual(
      new Set([
        'https://job-boards.greenhouse.io/acme',
        'https://jobs.ashbyhq.com/Orbit',
        'https://jobs.ashbyhq.com/orbit',
      ]),
    );
  });

  it('stores the index page as evidence, never the address a record held', () => {
    for (const p of proposalsOfIndexPage(PAGE, AT)) expect(p.evidenceUrl).toBe(AT);
  });

  it('hostile records give no proposal (D7)', () => {
    const hostile = [
      'https://93.184.216.34/acme',
      'file:///etc/passwd',
      'javascript:alert(1)',
      'https://user:pw@boards.greenhouse.io/acme',
      `https://boards.greenhouse.io/acme?x=${'a'.repeat(3000)}`,
      'https://boards.gr\u0435enhouse.io/acme',
      'https://boards.greenhouse.io:8443/acme',
      'https://localhost/acme',
    ]
      .map((url) => JSON.stringify({ url }))
      .join('\n');
    expect(proposalsOfIndexPage(hostile, AT)).toEqual([]);
  });
});

describe('the index finder walks the index one request a step (T-971 D3)', () => {
  const collinfo = JSON.stringify([
    { id: 'CC-MAIN-2026-50', name: 'December 2026' },
    { id: 'CC-MAIN-2026-46', name: 'November 2026' },
  ]);
  const index = (pagesOf: (pattern: string) => number | undefined) =>
    fakeFetcher((url) => {
      const u = new URL(url);
      if (u.pathname === '/collinfo.json') return { body: collinfo, type: 'application/json' };
      const pattern = u.searchParams.get('url') ?? '';
      const pages = pagesOf(pattern);
      if (pages === undefined) return { status: 404, body: '{"message": "No Captures found"}' };
      if (u.searchParams.get('showNumPages') === 'true') {
        return { body: JSON.stringify({ pages, pageSize: 5, blocks: pages }) };
      }
      return {
        body: `{"url": "https://${pattern.replace('/*', '')}/co-${u.searchParams.get('page') ?? ''}"}\n`,
      };
    });

  it('asks only the index host, reads the newest crawl, and ends after the last pattern', async () => {
    const { fetcher, log } = index((p) => (p === 'jobs.lever.co/*' ? 2 : undefined));
    let cursor: CommonCrawlCursor = startCursor(null, await newestCrawl(fetcher));
    expect(cursor).toEqual({
      crawl: 'CC-MAIN-2026-50',
      pattern: 0,
      page: 0,
      pages: null,
      done: false,
    });
    const keys: string[] = [];
    for (let i = 0; i < 50 && !cursor.done; i += 1) {
      const out = await commonCrawlStep(fetcher, cursor);
      keys.push(...out.proposals.map((p) => p.source.key));
      cursor = out.cursor;
    }
    expect(cursor.done).toBe(true);
    expect(keys).toEqual(['ats:lever:co-0', 'ats:lever:co-1']);
    // collinfo, one page count per pattern, and the two pages of the one pattern that has any.
    expect(log).toHaveLength(1 + COMMON_CRAWL_PATTERNS.length + 2);
    for (const url of log) expect(new URL(url).host).toBe('index.commoncrawl.org');
    for (const url of log.slice(1)) {
      expect(new URL(url).pathname).toBe('/CC-MAIN-2026-50-index');
      expect(new URL(url).searchParams.get('output')).toBe('json');
    }
    const pages = log.filter((u) => new URL(u).searchParams.has('page'));
    expect(pages.map((u) => new URL(u).searchParams.get('fl'))).toEqual(['url', 'url']);
    // A finished cursor makes no further request.
    const before = log.length;
    expect((await commonCrawlStep(fetcher, cursor)).done).toBe(true);
    expect(log).toHaveLength(before);
  });

  it('a newer crawl restarts the patterns; the same crawl resumes at the stored page', () => {
    const stored: CommonCrawlCursor = {
      crawl: 'CC-MAIN-2026-46',
      pattern: 3,
      page: 7,
      pages: 9,
      done: false,
    };
    expect(startCursor(stored, 'CC-MAIN-2026-46')).toBe(stored);
    expect(startCursor(stored, 'CC-MAIN-2026-50')).toEqual({
      crawl: 'CC-MAIN-2026-50',
      pattern: 0,
      page: 0,
      pages: null,
      done: false,
    });
    expect(
      isCommonCrawlCursor({ crawl: '../../etc', pattern: 0, page: 0, pages: null, done: false }),
    ).toBe(false);
  });

  it('an answer it does not understand ends the step with the cursor unchanged', async () => {
    const down = fakeFetcher(() => ({ status: 503, body: 'SlowDown' }));
    await expect(newestCrawl(down.fetcher)).rejects.toBeInstanceOf(IndexUnavailable);
    const cursor: CommonCrawlCursor = {
      crawl: 'CC-MAIN-2026-50',
      pattern: 0,
      page: 0,
      pages: 4,
      done: false,
    };
    await expect(commonCrawlStep(down.fetcher, cursor)).rejects.toBeInstanceOf(IndexUnavailable);
    const odd = fakeFetcher(() => ({ body: '[{"id": "https://evil.example/x"}]' }));
    await expect(newestCrawl(odd.fetcher)).rejects.toBeInstanceOf(IndexUnavailable);
  });
});
