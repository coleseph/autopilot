/** T-714 part 4: the crawler policy as data, pinned to its document (review conditions 1-3, AC 4). */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  CAPACITY_BEGIN,
  CAPACITY_END,
  capacityRows,
  renderCapacityTable,
  SEEDED_REGISTRY,
} from '../capacity.js';
import {
  CRAWL_POLICY,
  MAX_CRAWL_DELAY_MS,
  assertOverridesOnlyLower,
  budgetFor,
  crawlerUserAgent,
  hostClass,
  type CrawlPolicy,
} from '../crawl-policy.js';
import type { Fetcher } from '../fetcher.js';
import { RobotsCache, parseRobots } from '../robots.js';

const DOC = readFileSync(
  new URL('../../../../../docs/policies/crawler-policy.md', import.meta.url),
  'utf8',
);

/** Table rows as trimmed cells, without the header separator. */
function tableRows(block: string): string[][] {
  return block
    .split('\n')
    .filter((l) => l.startsWith('|') && !/^\|\s*-/.test(l))
    .map((l) =>
      l
        .slice(1, -1)
        .split('|')
        .map((c) => c.trim()),
    );
}

describe('CRAWL_POLICY is pinned to docs/policies/crawler-policy.md (condition 1)', () => {
  const section = DOC.slice(
    DOC.indexOf('## Per-host limits'),
    DOC.indexOf('## Rules that always win'),
  );
  const rows = tableRows(section).slice(1);

  it('T-714: the committed rates are 2/s and 6,000/h for ATS APIs, 1 per 2 s and 600/h per company host', () => {
    expect(CRAWL_POLICY.classes.ats_api).toEqual({
      windowMs: 1_000,
      perWindow: 2,
      perHour: 6_000,
      inFlightPerWorker: 2,
    });
    expect(CRAWL_POLICY.classes.company).toEqual({
      windowMs: 2_000,
      perWindow: 1,
      perHour: 600,
      inFlightPerWorker: 1,
    });
  });

  it('T-714: every class row in the document matches the code', () => {
    expect(rows.map((r) => r[0])).toEqual(['`ats_api`', '`company`']);
    for (const r of rows) {
      const cls = CRAWL_POLICY.classes[(r[0] ?? '').replaceAll('`', '') as 'ats_api' | 'company'];
      expect(r[2]).toBe(`${String(cls.windowMs / 1000)} s`);
      expect(Number(r[3])).toBe(cls.perWindow);
      expect(Number((r[4] ?? '').replaceAll(',', ''))).toBe(cls.perHour);
      expect(Number(r[5])).toBe(cls.inFlightPerWorker);
    }
    const hosts = (rows[0]?.[1] ?? '').split(',').map((h) => h.trim().replaceAll('`', ''));
    expect(hosts).toEqual([...CRAWL_POLICY.atsApiHosts]);
  });

  it('T-714: the document lists every override, and none in code may raise a limit', () => {
    // T-971: the first override, Common Crawl's URL index. The table in the document names each
    // host with its window, requests per window and hourly cap.
    const listed = [
      ...DOC.slice(
        DOC.indexOf('<!-- overrides:begin -->'),
        DOC.indexOf('<!-- overrides:end -->'),
      ).matchAll(/^\| `([a-z0-9.-]+)`\s*\| (\d+) s\s*\| (\d+)\s*\| ([\d,]+)\s*\|/gm),
    ].map((m) => [
      m[1],
      {
        windowMs: Number(m[2]) * 1_000,
        perWindow: Number(m[3]),
        perHour: Number((m[4] ?? '').replaceAll(',', '')),
      },
    ]);
    expect(Object.fromEntries(listed)).toEqual(CRAWL_POLICY.overrides);
    expect(Object.keys(CRAWL_POLICY.overrides)).toEqual(['index.commoncrawl.org']);
    expect(() => {
      assertOverridesOnlyLower();
    }).not.toThrow();
    const raising: CrawlPolicy = {
      ...CRAWL_POLICY,
      overrides: { 'api.lever.co': { windowMs: 1_000, perWindow: 3, perHour: 6_000 } },
    };
    expect(() => {
      assertOverridesOnlyLower(raising);
    }).toThrow(/raises a limit/);
    const lowering: CrawlPolicy = {
      ...CRAWL_POLICY,
      overrides: { 'api.lever.co': { windowMs: 2_000, perWindow: 1, perHour: 1_000 } },
    };
    expect(() => {
      assertOverridesOnlyLower(lowering);
    }).not.toThrow();
    expect(budgetFor('api.lever.co', undefined, lowering)).toEqual({
      windowMs: 2_000,
      perWindow: 1,
      perHour: 1_000,
    });
  });
});

describe('budgetFor and robots.txt Crawl-delay (condition 2)', () => {
  it('T-714: hosts map to their class, case-insensitively', () => {
    expect(hostClass('Boards-API.Greenhouse.io')).toBe('ats_api');
    expect(hostClass('acme.recruitee.com')).toBe('company');
    expect(budgetFor('api.ashbyhq.com')).toEqual({ windowMs: 1_000, perWindow: 2, perHour: 6_000 });
    expect(budgetFor('careers.acme.test')).toEqual({ windowMs: 2_000, perWindow: 1, perHour: 600 });
  });

  it('T-714: a stricter Crawl-delay wins; a looser one changes nothing', () => {
    expect(budgetFor('careers.acme.test', 10_000)).toEqual({
      windowMs: 10_000,
      perWindow: 1,
      perHour: 360,
    });
    expect(budgetFor('careers.acme.test', 1_000)).toEqual(budgetFor('careers.acme.test'));
    expect(budgetFor('careers.acme.test', 0)).toEqual(budgetFor('careers.acme.test'));
    expect(budgetFor('careers.acme.test', 86_400_000)).toEqual({
      windowMs: MAX_CRAWL_DELAY_MS,
      perWindow: 1,
      perHour: 1,
    });
  });

  it('T-714: parseRobots reads Crawl-delay for our group, falling back to *', () => {
    const txt = [
      'User-agent: *',
      'Crawl-delay: 5',
      'Disallow: /private',
      '',
      'User-agent: OtherBot',
      'Crawl-delay: 60',
    ].join('\n');
    const r = parseRobots(txt, 'AutopilotBot');
    expect(r.crawlDelayMs).toBe(5_000);
    expect(r.isAllowed('/private/x')).toBe(false);
    expect(
      parseRobots('User-agent: autopilotbot\nCrawl-delay: 2.5\n', 'AutopilotBot').crawlDelayMs,
    ).toBe(2_500);
    expect(
      parseRobots('User-agent: *\nCrawl-delay: soon\n', 'AutopilotBot').crawlDelayMs,
    ).toBeUndefined();
    expect(parseRobots('User-agent: *\nDisallow:\n', 'AutopilotBot').crawlDelayMs).toBeUndefined();
  });

  it('T-714: RobotsCache exposes a cached Crawl-delay without fetching', async () => {
    let calls = 0;
    const fetcher: Fetcher = (req) => {
      calls += 1;
      return Promise.resolve({
        status: 200,
        url: req.url,
        notModified: false,
        headers: {},
        body: Buffer.from('User-agent: *\nCrawl-delay: 30\n'),
        redirects: [],
      });
    };
    const robots = new RobotsCache(fetcher, 'AutopilotBot');
    expect(robots.crawlDelayMsFor('careers.acme.test')).toBeUndefined();
    await robots.isAllowed(new URL('https://careers.acme.test/jobs'));
    expect(robots.crawlDelayMsFor('careers.acme.test')).toBe(30_000);
    expect(calls).toBe(1);
  });
});

describe('User-Agent (condition 3)', () => {
  it('T-714: names the product and a contact page on the product domain, never an email', () => {
    const ua = crawlerUserAgent('https://app.autopilot.example');
    expect(ua).toBe('AutopilotBot/1.0 (+https://app.autopilot.example/bot)');
    expect(ua).not.toContain('@');
    expect(() => crawlerUserAgent('http://app.autopilot.example')).toThrow(/https/);
  });
});

describe('capacity model (AC 4)', () => {
  it('T-714: every host is under its hourly cap at the seeded registry size', () => {
    const rows = capacityRows();
    expect(rows).toHaveLength(SEEDED_REGISTRY.length);
    for (const r of rows) expect(r.totalPerHour).toBeLessThan(r.capPerHour);
    const gh = rows.find((r) => r.host === 'boards-api.greenhouse.io');
    expect(gh?.totalPerHour).toBeGreaterThan(2_000);
    expect(gh?.coldStartHours).toBeLessThan(36);
  });

  it('T-714: the document carries the generated table (pnpm gen:capacity)', () => {
    const block = DOC.slice(DOC.indexOf(CAPACITY_BEGIN), DOC.indexOf(CAPACITY_END));
    expect(tableRows(block)).toEqual(tableRows(renderCapacityTable()));
  });

  it('T-714: at 30,000 boards Greenhouse would exceed its cap, so the model is not vacuous', () => {
    const grown = SEEDED_REGISTRY.map((r) => ({ ...r, boards: r.boards * (30_000 / 9_000) }));
    const gh = capacityRows(grown).find((r) => r.host === 'boards-api.greenhouse.io');
    expect(gh?.totalPerHour).toBeGreaterThan(gh?.capPerHour ?? 0);
  });
});
