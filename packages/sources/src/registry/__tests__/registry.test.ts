/** T-304: directory seeding, board health, JSON-LD crawler, user-added boards. */
import { describe, expect, it } from 'vitest';
import { createDiscoveryRuntime } from '../../core/runtime.js';
import type { Clock } from '../../core/politeness.js';
import { fakeTransport, tableResolver, UA } from '../../core/__tests__/fakes.js';
import { boardFromUrl } from '../boards.js';
import { parseDirectory, seedFromDirectory, normalizeCompanyName } from '../directory.js';
import { discoverFromPage, extractFromHtml } from '../discover.js';
import { probeBoard, probeUrl } from '../health.js';
import { jobPostings, jsonLdBlocks, linkTargets } from '../html.js';
import type { BoardInput, RegistryStore } from '../types.js';
import { addUserBoard, MAX_USER_COMPANIES } from '../user-board.js';

class MemoryStore implements RegistryStore {
  boards = new Map<string, BoardInput>();
  upsertBoards(inputs: readonly BoardInput[]) {
    let created = 0;
    let existing = 0;
    for (const b of inputs) {
      const k = `${b.ats}/${b.slug}`;
      if (this.boards.has(k)) existing += 1;
      else {
        this.boards.set(k, b);
        created += 1;
      }
    }
    return Promise.resolve({ created, existing });
  }
  readonly added = new Map<string, Set<string>>();
  readonly confirmed = new Set<string>();
  countAddedBy(userId: string) {
    return Promise.resolve(
      [...this.added].filter(([k, who]) => who.has(userId) && !this.confirmed.has(k)).length,
    );
  }
  addUserBoard(input: { userId: string; ats: string; slug: string }) {
    const k = `${input.ats}/${input.slug}`;
    const created = !this.added.has(k);
    this.added.set(k, (this.added.get(k) ?? new Set<string>()).add(input.userId));
    return Promise.resolve({ created, confirmed: this.confirmed.has(k) });
  }
}

function directoryJson(n: number): string {
  const kinds = ['greenhouse', 'ashby', 'lever'];
  return JSON.stringify(
    Array.from({ length: n }, (_, i) => ({
      company: `Company ${String(i)}, Inc.`,
      ats: kinds[i % 3],
      slug: `company-${String(i)}`,
      website: `https://www.company${String(i)}.com/careers`,
    })),
  );
}

describe('directory import (AC 1)', () => {
  it('seeds at least 9,000 boards, each with a known ATS and a valid slug', async () => {
    const store = new MemoryStore();
    const s = await seedFromDirectory(store, directoryJson(9500));
    expect(s.created).toBe(9500);
    expect(store.boards.size).toBeGreaterThanOrEqual(9000);
    expect(s.rejected).toBe(0);
    const first = store.boards.get('greenhouse/company-0');
    expect(first).toMatchObject({ domain: 'company0.com', discoveredVia: 'directory' });
  });

  it('is idempotent and reports duplicates inside the file', async () => {
    const store = new MemoryStore();
    const text = JSON.stringify([
      { company: 'A', ats: 'lever', slug: 'a' },
      { company: 'A again', ats: 'lever', slug: 'A' }, // same board after lowercasing
    ]);
    expect((await seedFromDirectory(store, text)).duplicates).toBe(1);
    expect((await seedFromDirectory(store, text)).created).toBe(0);
  });

  it('rejects unknown ATS kinds, bad slugs and missing names; never stores them', () => {
    const p = parseDirectory(
      JSON.stringify([
        { company: 'X', ats: 'workday', slug: 'x' },
        { company: 'Y', ats: 'lever', slug: '../etc' },
        { ats: 'lever', slug: 'z' },
        { company: 'Ok', ats: 'ashby', slug: 'OkCo' },
      ]),
    );
    expect(p.rejected.map((r) => r.reason)).toEqual(['ats', 'slug', 'company']);
    expect(p.entries).toHaveLength(1);
    expect(p.entries[0]?.slug).toBe('OkCo'); // Ashby slugs are case-sensitive
  });

  it('parses CSV with quoted fields and alternate column names', () => {
    const p = parseDirectory(
      'company_name,platform,board_slug,domain\n"Acme, Inc.",Greenhouse,acme,acme.com\n',
    );
    expect(p.entries[0]).toMatchObject({
      company: 'Acme, Inc.',
      ats: 'greenhouse',
      slug: 'acme',
      domain: 'acme.com',
    });
  });

  it('normalizes company names', () => {
    expect(normalizeCompanyName('Acme, Inc.')).toBe('acme');
    expect(normalizeCompanyName('ACME Corporation')).toBe('acme');
    expect(normalizeCompanyName('Inc')).toBe('inc');
  });
});

describe('board health', () => {
  const run = async (
    status: number,
    headers: Record<string, string> = {},
    board = { ats: 'greenhouse', slug: 'acme', etag: null as string | null },
  ) => {
    const rt = createDiscoveryRuntime({
      userAgent: UA,
      transport: fakeTransport(() => ({ status, headers, body: '{}' })),
      resolve: tableResolver(),
      hostPolicy: { maxConcurrent: 4, minIntervalMs: 0 },
    });
    return probeBoard(rt.fetcher, board);
  };
  it('maps statuses to outcomes', async () => {
    expect(await run(200, { etag: '"v1"' })).toEqual({ kind: 'ok', etag: '"v1"' });
    expect(await run(304)).toEqual({ kind: 'not_modified' });
    expect(await run(404)).toEqual({ kind: 'gone' });
    expect(await run(410)).toEqual({ kind: 'gone' });
    expect((await run(500)).kind).toBe('error');
    expect((await run(429)).kind).toBe('error');
  });
  it('unsupported ATS kinds are not probed', async () => {
    expect(await run(200, {}, { ats: 'jsonld', slug: 'example.com', etag: null })).toEqual({
      kind: 'unsupported',
    });
    expect(probeUrl('jsonld', 'x')).toBeUndefined();
  });
  it('a network failure is an error, not a conclusion that the board is gone', async () => {
    const rt = createDiscoveryRuntime({
      userAgent: UA,
      transport: () => Promise.reject(new Error('ECONNRESET')),
      resolve: tableResolver(),
    });
    expect((await probeBoard(rt.fetcher, { ats: 'lever', slug: 'x' })).kind).toBe('error');
  });
});

describe('boardFromUrl', () => {
  it.each([
    ['https://boards.greenhouse.io/acme', 'greenhouse', 'acme'],
    ['https://job-boards.greenhouse.io/acme/jobs/123', 'greenhouse', 'acme'],
    ['https://boards-api.greenhouse.io/v1/boards/acme/jobs', 'greenhouse', 'acme'],
    ['https://jobs.lever.co/Acme', 'lever', 'acme'],
    ['https://jobs.ashbyhq.com/AcmeCo', 'ashby', 'AcmeCo'],
  ])('%s', (url, ats, slug) => {
    expect(boardFromUrl(url)).toMatchObject({ ats, slug });
  });
  it.each([
    'http://jobs.lever.co/acme',
    'https://example.com/jobs',
    'https://boards.greenhouse.io/embed/job_board',
    'nope',
  ])('rejects %s', (url) => {
    expect(boardFromUrl(url)).toBeUndefined();
  });
});

const PAGE = `<html><head>
<script type="application/ld+json">{"@context":"https://schema.org","@graph":[{"@type":"JobPosting","title":"Engineer","hiringOrganization":{"@type":"Organization","name":"Acme"},"url":"https://jobs.lever.co/acme/0a1b2c3d-0a1b-4c3d-8a1b-0a1b2c3d4e5f"}]}</script>
<script type="application/ld+json">{ broken json</script>
</head><body><a href="https://boards.greenhouse.io/acme-gh">Careers</a>
<a href='/relative'>x</a><iframe src="https://evil.example/boards.greenhouse.io/x"></iframe></body></html>`;

describe('JSON-LD and link extraction', () => {
  it('finds JobPosting objects, skips broken JSON, collects links', () => {
    const blocks = jsonLdBlocks(PAGE);
    expect(blocks).toHaveLength(1);
    expect(jobPostings(blocks)).toHaveLength(1);
    expect(linkTargets(PAGE)).toContain('https://boards.greenhouse.io/acme-gh');
  });
  it('extracts boards, organization and posting count', () => {
    const r = extractFromHtml(PAGE, 'https://acme.example/careers');
    expect(r.boards.map((b) => `${b.ats}/${b.slug}`).sort()).toEqual([
      'greenhouse/acme-gh',
      'lever/acme',
    ]);
    expect(r.jobPostingCount).toBe(1);
    expect(r.organization).toBe('Acme');
  });
  it('is bounded on hostile input', () => {
    const hostile = '<script type="application/ld+json">'.repeat(100_000);
    const t = Date.now();
    jsonLdBlocks(hostile);
    linkTargets('href='.repeat(200_000));
    expect(Date.now() - t).toBeLessThan(2000);
  });
});

function runtimeFor(
  pages: Record<string, { status: number; type?: string; body: string }>,
  sleeps: number[] = [],
) {
  let now = 0;
  const clock: Clock = {
    now: () => now,
    sleep: (ms) => {
      sleeps.push(ms);
      now += ms;
      return Promise.resolve();
    },
  };
  const requested: string[] = [];
  const rt = createDiscoveryRuntime({
    userAgent: UA,
    resolve: tableResolver(),
    clock,
    hostPolicy: { maxConcurrent: 1, minIntervalMs: 1000 },
    transport: fakeTransport((req) => {
      requested.push(req.url.pathname);
      const page = pages[req.url.pathname];
      return page
        ? {
            status: page.status,
            headers: { 'content-type': page.type ?? 'text/html' },
            body: page.body,
          }
        : { status: 404, body: '' };
    }),
  });
  return { rt, requested };
}

describe('crawler respects robots.txt and rate limits (AC 2)', () => {
  it('does not fetch a page robots.txt disallows', async () => {
    const { rt, requested } = runtimeFor({
      '/robots.txt': { status: 200, type: 'text/plain', body: 'User-agent: *\nDisallow: /careers' },
      '/careers': { status: 200, body: PAGE },
    });
    expect(await discoverFromPage(rt, 'https://acme.example/careers')).toEqual({
      kind: 'disallowed',
    });
    expect(requested).toEqual(['/robots.txt']);
  });

  it('unreachable robots.txt (5xx) means do not crawl', async () => {
    const { rt, requested } = runtimeFor({
      '/robots.txt': { status: 503, body: '' },
      '/careers': { status: 200, body: PAGE },
    });
    expect((await discoverFromPage(rt, 'https://acme.example/careers')).kind).toBe('disallowed');
    expect(requested).not.toContain('/careers');
  });

  it('spaces successive requests to one host by the host policy', async () => {
    const sleeps: number[] = [];
    const { rt } = runtimeFor(
      {
        '/robots.txt': { status: 404, body: '' },
        '/a': { status: 200, body: PAGE },
        '/b': { status: 200, body: PAGE },
      },
      sleeps,
    );
    await discoverFromPage(rt, 'https://acme.example/a');
    await discoverFromPage(rt, 'https://acme.example/b');
    expect(sleeps.length).toBeGreaterThan(0);
    expect(sleeps.every((ms) => ms > 0 && ms <= 1000)).toBe(true);
  });

  it('non-HTML and non-https pages are not parsed', async () => {
    const { rt } = runtimeFor({
      '/robots.txt': { status: 404, body: '' },
      '/x.json': { status: 200, type: 'application/json', body: '{}' },
    });
    expect((await discoverFromPage(rt, 'https://acme.example/x.json')).kind).toBe('not_html');
    expect((await discoverFromPage(rt, 'http://acme.example/x')).kind).toBe('unreachable');
  });
});

describe('user-added boards (AB-04)', () => {
  const USER = 'u1';
  it('accepts a known ATS board without crawling', async () => {
    const store = new MemoryStore();
    const { rt, requested } = runtimeFor({});
    const r = await addUserBoard(
      { ...rt, store },
      { userId: USER, url: 'https://boards.greenhouse.io/acme' },
    );
    expect(r).toMatchObject({ status: 'added', ats: 'greenhouse', slug: 'acme' });
    expect(requested).toEqual([]);
    expect(store.added.get('greenhouse/acme')).toEqual(new Set([USER]));
    // T-894 D6: while nobody has confirmed the board, a second add also ends as added
    expect(
      (
        await addUserBoard(
          { ...rt, store },
          { userId: USER, url: 'https://boards.greenhouse.io/acme' },
        )
      ).status,
    ).toBe('added');
    store.confirmed.add('greenhouse/acme');
    expect(
      (
        await addUserBoard(
          { ...rt, store },
          { userId: 'u9', url: 'https://boards.greenhouse.io/acme' },
        )
      ).status,
    ).toBe('exists');
  });

  it('accepts a career page with JobPosting JSON-LD, rejects one without', async () => {
    const store = new MemoryStore();
    const ld = '<script type="application/ld+json">{"@type":"JobPosting","title":"x"}</script>';
    const { rt } = runtimeFor({
      '/robots.txt': { status: 404, body: '' },
      '/jobs': { status: 200, body: `<html>${ld}</html>` },
      '/blog': { status: 200, body: '<html>hello</html>' },
    });
    const ok = await addUserBoard(
      { ...rt, store },
      { userId: USER, url: 'https://self.example/jobs' },
    );
    expect(ok).toMatchObject({ status: 'added', ats: 'jsonld', slug: 'self.example' });
    const no = await addUserBoard(
      { ...rt, store },
      { userId: USER, url: 'https://blog.example/blog' },
    );
    expect(no).toEqual({ status: 'rejected', reason: 'not_a_board' });
  });

  it('never fetches aggregators and honours robots', async () => {
    const store = new MemoryStore();
    const { rt, requested } = runtimeFor({
      '/robots.txt': { status: 200, type: 'text/plain', body: 'User-agent: *\nDisallow: /' },
    });
    expect(
      await addUserBoard(
        { ...rt, store },
        { userId: USER, url: 'https://www.linkedin.com/jobs/view/123' },
      ),
    ).toEqual({
      status: 'rejected',
      reason: 'aggregator',
    });
    expect(
      await addUserBoard({ ...rt, store }, { userId: USER, url: 'https://r.example/jobs' }),
    ).toEqual({ status: 'rejected', reason: 'robots' });
    expect(requested).toEqual(['/robots.txt']);
    expect(await addUserBoard({ ...rt, store }, { userId: USER, url: 'not a url' })).toEqual({
      status: 'rejected',
      reason: 'invalid_url',
    });
  });

  it('caps boards per user', async () => {
    const store = new MemoryStore();
    const { rt } = runtimeFor({});
    for (let i = 0; i < MAX_USER_COMPANIES; i++) {
      const r = await addUserBoard(
        { ...rt, store },
        {
          userId: USER,
          url: `https://boards.greenhouse.io/c${String(i)}`,
        },
      );
      expect(r.status).toBe('added');
    }
    expect(
      await addUserBoard(
        { ...rt, store },
        { userId: USER, url: 'https://boards.greenhouse.io/extra' },
      ),
    ).toEqual({ status: 'rejected', reason: 'limit' });
    expect(
      (
        await addUserBoard(
          { ...rt, store },
          { userId: 'u2', url: 'https://boards.greenhouse.io/other' },
        )
      ).status,
    ).toBe('added');
  });
});
