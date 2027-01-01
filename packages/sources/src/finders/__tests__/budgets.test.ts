import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { assertOverridesOnlyLower, budgetFor, CRAWL_POLICY } from '../../core/crawl-policy.js';
import {
  COMMON_CRAWL_HOST,
  FINDER_BUDGETS,
  FINDER_INDEX_HOSTS,
  FINDER_NAMES,
  type FinderBudget,
} from '../budgets.js';
import { COMMON_CRAWL_PATTERNS } from '../common-crawl.js';
import { FinderBudgetSpent, meteredFetcher, RunMeter } from '../meter.js';
import { sourceOf } from '../../registry/identity.js';
import type { Fetcher } from '../../core/fetcher.js';

const DOC = readFileSync(
  new URL('../../../../../docs/policies/crawler-policy.md', import.meta.url),
  'utf8',
);

const num = (cell: string): number | undefined =>
  cell.trim() === '-' ? undefined : Number(cell.trim().replaceAll(',', ''));

describe('finder budgets (T-971 D3)', () => {
  it('are the table in docs/policies/crawler-policy.md, row for row', () => {
    const table = DOC.slice(
      DOC.indexOf('<!-- finders:begin -->'),
      DOC.indexOf('<!-- finders:end -->'),
    );
    const rows = [
      ...table.matchAll(/^\| `([a-z_]+)`\s*\|([^|]+)\|([^|]+)\|([^|]+)\|([^|]+)\|([^|]+)\|/gm),
    ];
    const documented: Record<string, FinderBudget> = Object.fromEntries(
      rows.map((m): [string, FinderBudget] => {
        const items = num(m[5] ?? '');
        const budget: FinderBudget = {
          requests: num(m[2] ?? '') ?? -1,
          megabytes: num(m[3] ?? '') ?? -1,
          minutes: num(m[4] ?? '') ?? -1,
          ...(items === undefined ? {} : { items }),
          everyHours: num(m[6] ?? '') ?? -1,
        };
        return [m[1] ?? '', budget];
      }),
    );
    expect(documented).toEqual(FINDER_BUDGETS);
    expect(Object.keys(documented)).toEqual([...FINDER_NAMES]);
  });

  it('the index host has its own lower limit, and it is the only index host', () => {
    expect(FINDER_INDEX_HOSTS).toEqual([COMMON_CRAWL_HOST]);
    expect(budgetFor(COMMON_CRAWL_HOST)).toEqual({ windowMs: 2_000, perWindow: 1, perHour: 300 });
    expect(() => {
      assertOverridesOnlyLower();
    }).not.toThrow();
    // A whole run fits in the host's hourly cap.
    expect(FINDER_BUDGETS.common_crawl.requests).toBeLessThanOrEqual(
      CRAWL_POLICY.overrides[COMMON_CRAWL_HOST]?.perHour ?? 0,
    );
  });

  it('every index pattern is a hiring-system address form, never another host', () => {
    for (const pattern of COMMON_CRAWL_PATTERNS) {
      const example = `https://${pattern.replace('*.', 'acme.').replace('/*', '/acme')}`;
      expect(sourceOf(example)?.kind, pattern).toBe('ats');
    }
  });
});

describe('the run meter (T-971 D3)', () => {
  const budget: FinderBudget = { requests: 3, megabytes: 1, minutes: 10, everyHours: 1 };
  const answer =
    (bytes: number): Fetcher =>
    () =>
      Promise.resolve({
        status: 200,
        url: 'https://index.commoncrawl.org/',
        notModified: false,
        headers: {},
        body: Buffer.alloc(bytes),
        redirects: [],
      });

  it('refuses the request after the last one the budget covers', async () => {
    const meter = new RunMeter(budget, () => 0);
    const fetch = meteredFetcher(answer(10), meter);
    for (let i = 0; i < 3; i += 1) await fetch({ url: 'https://index.commoncrawl.org/' });
    await expect(fetch({ url: 'https://index.commoncrawl.org/' })).rejects.toMatchObject({
      reason: 'requests',
    });
    expect(meter.requests).toBe(3);
    expect(meter.bytes).toBe(30);
  });

  it('a redirect the fetch followed counts as a request of its own', async () => {
    const meter = new RunMeter(budget, () => 0);
    const hopped: Fetcher = () =>
      Promise.resolve({
        status: 200,
        url: 'https://www.acme.example/',
        notModified: false,
        headers: {},
        body: Buffer.alloc(5),
        redirects: ['https://acme.example/', 'https://acme.example/home'],
      });
    await meteredFetcher(hopped, meter)({ url: 'https://acme.example/' });
    expect(meter.requests).toBe(3);
    await expect(
      meteredFetcher(hopped, meter)({ url: 'https://acme.example/' }),
    ).rejects.toMatchObject({ reason: 'requests' });
  });

  it('stops on bytes once the limit is reached, and on time by its own clock', async () => {
    let now = 0;
    const meter = new RunMeter(budget, () => now);
    const fetch = meteredFetcher(answer(600_000), meter);
    await fetch({ url: 'https://index.commoncrawl.org/' });
    expect(meter.spent()).toBeNull();
    await fetch({ url: 'https://index.commoncrawl.org/' });
    expect(meter.spent()).toBe('bytes');
    await expect(fetch({ url: 'https://index.commoncrawl.org/' })).rejects.toBeInstanceOf(
      FinderBudgetSpent,
    );
    const timed = new RunMeter(budget, () => now);
    now = 10 * 60_000 - 1;
    expect(timed.spent()).toBeNull();
    now += 1;
    expect(timed.spent()).toBe('time');
  });

  it('a finder with no request budget makes none', async () => {
    const meter = new RunMeter(FINDER_BUDGETS.posting_link, () => 0);
    await expect(
      meteredFetcher(answer(1), meter)({ url: 'https://index.commoncrawl.org/' }),
    ).rejects.toMatchObject({ reason: 'requests' });
    expect(meter.spent()).toBeNull();
  });
});
