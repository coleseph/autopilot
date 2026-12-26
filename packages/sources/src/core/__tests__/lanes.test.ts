import { describe, expect, it } from 'vitest';
import { AGGREGATOR_META } from '../../aggregators/registry.js';
import { CRAWL_POLICY, hostClass } from '../crawl-policy.js';
import { CRAWL_LANE_NAMES, hostKeyOf, laneOf } from '../lanes.js';

describe('T-950 lanes', () => {
  it('puts every hiring-system API host in the ats_feed lane and the ats_api host class', () => {
    const feeds = ['greenhouse', 'lever', 'ashby', 'smartrecruiters', 'workable'];
    const hosts = feeds.map((ats) => hostKeyOf({ ats, slug: 'acme' }));
    expect(feeds.map(laneOf)).toEqual(feeds.map(() => 'ats_feed'));
    expect([...hosts].sort()).toEqual([...CRAWL_POLICY.atsApiHosts].sort());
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
