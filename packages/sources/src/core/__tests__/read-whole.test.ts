/**
 * T-950 §D3, read whole: a connector's list() either returns every page or throws. A listing cut
 * short at the connector's page cap says so (`complete: false`), so no job is closed on it; a page
 * that fails partway is a failed refresh, never a short listing. Every connector that pages is
 * covered: SmartRecruiters, Arbeitnow, Hacker News and The Muse.
 */
import { describe, expect, it } from 'vitest';
import { arbeitnowConnector } from '../../aggregators/arbeitnow.js';
import { hnConnector } from '../../aggregators/hn.js';
import { museConnector } from '../../aggregators/muse.js';
import { smartrecruitersConnector } from '../../ats/smartrecruiters.js';
import type { BoardRef, DiscoveryClient, SourceConnector } from '../connector.js';
import type { FetchResult } from '../fetcher.js';

const board = (ats: string, slug: string): BoardRef => ({
  id: '00000000-0000-4000-8000-000000000001',
  ats,
  slug,
  url: null,
  etag: null,
});

const json = (body: unknown): FetchResult => ({
  status: 200,
  url: 'https://example.test/',
  notModified: false,
  headers: { 'content-type': 'application/json' },
  body: Buffer.from(JSON.stringify(body)),
  redirects: [],
});

interface PagedCase {
  readonly name: string;
  readonly connector: SourceConnector;
  readonly board: BoardRef;
  /** The nth request's page, when more pages follow it. */
  readonly more: (n: number) => unknown;
  /** The last page of a short listing. */
  readonly last: (n: number) => unknown;
}

const CASES: readonly PagedCase[] = [
  {
    name: 'smartrecruiters',
    connector: smartrecruitersConnector,
    board: board('smartrecruiters', 'acme'),
    more: (n) => ({ totalFound: 100_000, content: [{ id: `sr-${String(n)}`, name: 'Engineer' }] }),
    last: (n) => ({ totalFound: n + 1, content: [{ id: `sr-${String(n)}`, name: 'Engineer' }] }),
  },
  {
    name: 'arbeitnow',
    connector: arbeitnowConnector,
    board: board('arbeitnow', 'all'),
    more: (n) => ({
      data: [
        { slug: `a-${String(n)}`, company_name: 'Acme', title: 'Engineer', url: 'https://x.test' },
      ],
      links: { next: 'https://www.arbeitnow.com/api/job-board-api?page=next' },
    }),
    last: (n) => ({
      data: [
        { slug: `a-${String(n)}`, company_name: 'Acme', title: 'Engineer', url: 'https://x.test' },
      ],
      links: { next: null },
    }),
  },
  {
    name: 'hacker news',
    connector: hnConnector,
    board: board('hn_whos_hiring', '4242'),
    more: (n) => ({
      nbPages: 1000,
      hits: [{ objectID: `h-${String(n)}`, parent_id: 4242, comment_text: 'Acme | Engineer' }],
    }),
    last: (n) => ({
      nbPages: n,
      hits: [{ objectID: `h-${String(n)}`, parent_id: 4242, comment_text: 'Acme | Engineer' }],
    }),
  },
  {
    name: 'the muse',
    connector: museConnector,
    board: board('the_muse', 'all'),
    more: (n) => ({
      page_count: 1000,
      results: [{ id: n, name: 'Engineer', refs: { landing_page: 'https://x.test' } }],
    }),
    last: (n) => ({
      page_count: n,
      results: [{ id: n, name: 'Engineer', refs: { landing_page: 'https://x.test' } }],
    }),
  },
];

/** A client that answers each request with `answer(requestNumber)`, counting from 1. */
function client(answer: (n: number) => unknown): { c: DiscoveryClient; calls: () => number } {
  let n = 0;
  return {
    c: {
      fetch: () => {
        n += 1;
        const a = answer(n);
        if (a instanceof Error) return Promise.reject(a);
        return Promise.resolve(json(a));
      },
    },
    calls: () => n,
  };
}

describe('T-950 read whole', () => {
  for (const t of CASES) {
    describe(t.name, () => {
      it('T-950 read whole: a listing that fits its pages is complete', async () => {
        const { c } = client((n) => (n < 2 ? t.more(n) : t.last(n)));
        const listed = await t.connector.list(t.board, c);
        expect(listed.postings.length).toBe(2);
        expect(listed.complete ?? true).toBe(true);
      });

      it('T-950 read whole: a listing cut short at the page cap says it is not complete', async () => {
        const { c, calls } = client((n) => t.more(n));
        const listed = await t.connector.list(t.board, c);
        expect(calls()).toBeGreaterThan(1);
        expect(listed.postings).toHaveLength(calls());
        expect(listed.complete).toBe(false);
      });

      it('T-950 read whole: a page that fails partway is a failed refresh, never a short listing', async () => {
        const { c } = client((n) => (n === 2 ? new Error('connection reset') : t.more(n)));
        await expect(t.connector.list(t.board, c)).rejects.toThrow('connection reset');
      });
    });
  }
});
