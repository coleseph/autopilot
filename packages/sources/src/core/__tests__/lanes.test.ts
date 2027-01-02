import { describe, expect, it } from 'vitest';
import { AGGREGATOR_META } from '../../aggregators/registry.js';
import { CRAWL_POLICY, hostClass } from '../crawl-policy.js';
import { readFileSync } from 'node:fs';
import {
  CRAWL_WORKERS,
  LANE_BEGIN,
  LANE_END,
  laneCapacityRows,
  laneThroughput,
  renderLaneTable,
} from '../capacity.js';
import { CRAWL_LANE_NAMES, CRAWL_LANES, hostKeyOf, laneOf } from '../lanes.js';

describe('T-950 lanes', () => {
  it('puts every hiring-system API host in the ats_feed lane and the ats_api host class', () => {
    const feeds = ['greenhouse', 'lever', 'ashby', 'smartrecruiters', 'workable'];
    const hosts = feeds.map((ats) => hostKeyOf({ ats, slug: 'acme' }));
    expect(feeds.map(laneOf)).toEqual(feeds.map(() => 'ats_feed'));
    // T-830 AC 4: Lever's EU host is the one API host a plain lever board does not reach.
    expect([...hosts, 'api.eu.lever.co'].sort()).toEqual([...CRAWL_POLICY.atsApiHosts].sort());
    expect(hosts.map((h) => hostClass(h))).toEqual(hosts.map(() => 'ats_api'));
  });

  it('puts every aggregator in the job_board lane on the host its metadata names', () => {
    for (const meta of AGGREGATOR_META) {
      expect(laneOf(meta.key)).toBe('job_board');
      expect(hostKeyOf({ ats: meta.key, slug: 'all' })).toBe(meta.host);
    }
  });

  it('puts a per-company site in company_site on its own host', () => {
    expect(laneOf('recruitee')).toBe('company_site');
    expect(hostKeyOf({ ats: 'recruitee', slug: 'Acme' })).toBe('acme.recruitee.com');
    expect(laneOf('careers_page')).toBe('company_site');
    expect(
      hostKeyOf({ ats: 'careers_page', slug: 'x', url: 'https://Jobs.Example.com/a?b=c' }),
    ).toBe('jobs.example.com');
    expect(hostKeyOf({ ats: 'careers_page', slug: 'x', url: null })).toBe('unknown');
  });

  it('knows exactly the four lanes of the design', () => {
    expect([...CRAWL_LANE_NAMES]).toEqual([
      'ats_feed',
      'company_site',
      'job_board',
      'source_finding',
    ]);
    expect(laneOf('__proto__')).toBe('company_site');
  });
});

describe('T-950 lane settings and capacity', () => {
  it('T-950 gives every lane settings, and a deadline under its lease and over a request', () => {
    expect(Object.keys(CRAWL_LANES).sort()).toEqual([...CRAWL_LANE_NAMES].sort());
    for (const lane of CRAWL_LANE_NAMES) {
      const s = CRAWL_LANES[lane];
      expect(s.deadlineSeconds, lane).toBeLessThan(s.leaseSeconds);
      expect(s.requestTimeoutSeconds, lane).toBeLessThan(s.deadlineSeconds);
      expect(s.slots, lane).toBeGreaterThan(0);
    }
  });

  it('T-950 computes throughput as slots x workers x 3,600 over the mean seconds of a refresh', () => {
    expect(laneThroughput(CRAWL_LANES.ats_feed, 3, 1.2)).toBe((16 * 3 * 3600) / 1.2);
    expect(laneThroughput({ ...CRAWL_LANES.ats_feed, slots: 1 }, 1, 3600)).toBe(1);
  });

  it('T-950 covers the seeded registry with three workers in every lane that has boards', () => {
    expect(CRAWL_WORKERS).toBe(3);
    for (const row of laneCapacityRows()) {
      if (row.needPerHour > 0)
        expect(row.throughputPerHour, row.lane).toBeGreaterThan(row.needPerHour * 2);
    }
  });

  it('T-950 the crawler policy carries the generated lane table (pnpm gen:capacity)', () => {
    const doc = readFileSync(
      new URL('../../../../../docs/policies/crawler-policy.md', import.meta.url),
      'utf8',
    );
    const block = doc.slice(doc.indexOf(LANE_BEGIN) + LANE_BEGIN.length, doc.indexOf(LANE_END));
    const cells = (t: string) =>
      t
        .split('\n')
        .filter((l) => l.startsWith('|') && !/^\|[-| ]+\|$/.test(l))
        .map((l) => l.split('|').map((c) => c.trim()));
    expect(cells(block)).toEqual(cells(renderLaneTable()));
  });
});
