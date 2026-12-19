/**
 * T-604 AC 1 (design section 12, test 2): a full crawl against recorded company pages whose /team
 * page links to LinkedIn profiles and to a GitHub org. Every request host is the company domain,
 * the run stops at the request cap, robots.txt is honoured and hosts are paced, and none of the
 * off-site URLs on the page reach a stored candidate.
 */
import { describe, expect, it } from 'vitest';
import { MAX_FETCHES_PER_RUN, OUTREACH_HOST_INTERVAL_MS, createOutreachCrawler } from '../crawl.js';
import { SITE_JSONLD, SITE_MAILTO, SITE_TEAM_LINKS } from './fixtures.js';
import { UA, recordingTransport, resolver, virtualClock } from './harness.js';

const SITE = {
  'acme.example/about': { body: SITE_JSONLD },
  'acme.example/team': { body: SITE_TEAM_LINKS },
  'acme.example/contact': { body: SITE_MAILTO },
};

describe('outreach crawl against recorded pages', () => {
  it('requests only the company domain, reads three pages and stores no off-site URL', async () => {
    const transport = recordingTransport(SITE);
    const clock = virtualClock();
    const c = createOutreachCrawler({
      userAgent: UA,
      domains: ['acme.example'],
      transport,
      resolve: resolver,
      clock,
    });
    const r = await c.crawl('acme.example');
    expect(r.pagesRead).toBe(3);
    expect(new Set(transport.requests.map((q) => q.host))).toEqual(new Set(['acme.example']));
    for (const q of transport.requests) {
      expect(q.host).not.toMatch(/linkedin|licdn|github|indeed|glassdoor/);
    }
    const stored = JSON.stringify(r.candidates);
    for (const bad of ['linkedin', 'licdn', 'github', 'glassdoor', 'indeed']) {
      expect(stored).not.toContain(bad);
    }
    expect(
      r.candidates.every((x) => x.sourceUrl?.startsWith('https://acme.example/') === true),
    ).toBe(true);
    expect(r.candidates.map((x) => x.name).filter((n) => n !== null)).toEqual(
      expect.arrayContaining(['Dana Whitfield', 'Ines Duarte', 'Priya Nair']),
    );
  });

  it('paces the host at least two seconds between requests', async () => {
    const transport = recordingTransport(SITE);
    const clock = virtualClock();
    const c = createOutreachCrawler({
      userAgent: UA,
      domains: ['acme.example'],
      transport,
      resolve: resolver,
      clock,
    });
    await c.crawl('acme.example');
    expect(clock.slept.length).toBeGreaterThan(0);
    expect(clock.now()).toBeGreaterThanOrEqual(
      (transport.requests.length - 1) * OUTREACH_HOST_INTERVAL_MS,
    );
  });

  it('honours robots.txt: a disallowed path is not fetched', async () => {
    const transport = recordingTransport({
      ...SITE,
      'acme.example/robots.txt': {
        type: 'text/plain',
        body: 'User-agent: *\nDisallow: /team\n',
      },
    });
    const c = createOutreachCrawler({
      userAgent: UA,
      domains: ['acme.example'],
      transport,
      resolve: resolver,
      clock: virtualClock(),
    });
    const r = await c.crawl('acme.example');
    expect(transport.requests.some((q) => q.path === '/team')).toBe(false);
    expect(r.refused['robots_disallowed']).toBe(1);
    expect(r.pagesRead).toBe(2);
  });

  it('stops at the per-run request cap across companies, robots.txt included', async () => {
    const domains = Array.from({ length: 6 }, (_, i) => `co${String(i)}.example`);
    const pages = Object.fromEntries(
      domains.flatMap((d) =>
        [`${d}/about`, `${d}/team`, `${d}/people`].map((k) => [k, { body: '<h1>x</h1>' }]),
      ),
    );
    const transport = recordingTransport(pages);
    const c = createOutreachCrawler({
      userAgent: UA,
      domains,
      transport,
      resolve: resolver,
      clock: virtualClock(),
    });
    const stops: (string | null)[] = [];
    for (const d of domains) stops.push((await c.crawl(d)).stopped);
    expect(transport.requests.length).toBeLessThanOrEqual(MAX_FETCHES_PER_RUN);
    expect(c.fetchCount()).toBe(MAX_FETCHES_PER_RUN);
    expect(stops).toContain('fetch_cap');
  });

  it('records refusals as counts only, with no page text', async () => {
    const transport = recordingTransport({
      'acme.example/about': { status: 500 },
      'acme.example/team': { type: 'application/pdf', body: '%PDF' },
    });
    const c = createOutreachCrawler({
      userAgent: UA,
      domains: ['acme.example'],
      transport,
      resolve: resolver,
      clock: virtualClock(),
    });
    const r = await c.crawl('acme.example');
    expect(r.refused).toMatchObject({ status_500: 1, not_html: 1 });
    expect(JSON.stringify(r)).not.toContain('PDF');
  });
});
