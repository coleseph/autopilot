import { SCHEDULED_JOBS } from '@autopilot/contracts';
import {
  boardConnectors,
  COMMON_CRAWL_HOST,
  CRAWL_POLICY,
  FINDER_BUDGETS,
  FINDER_INDEX_HOSTS,
  FINDER_NAMES,
} from '@autopilot/sources';
import { describe, expect, it, vi } from 'vitest';
import { WORKER_EGRESS_HOSTS } from '../main.js';
import { SOURCE_FINDER_JOBS, sourceFinderJobs } from './jobs.js';

describe('the source finder jobs (T-971 D3)', () => {
  it('one scheduled job per finder, at the cadence of its budget and inside its time limit', () => {
    expect(SOURCE_FINDER_JOBS).toEqual([
      ...FINDER_NAMES.map((f) => `source_finder.${f}`),
      'source_finder.check',
      'source_finder.weekly_report',
    ]);
    for (const finder of FINDER_NAMES) {
      const job = SCHEDULED_JOBS[`source_finder.${finder}`];
      const budget = FINDER_BUDGETS[finder];
      expect(job.everyMs, finder).toBe(budget.everyHours * 3_600_000);
      // The job's own time limit ends after the run's, so a run always closes its row itself.
      expect(job.timeoutMs, finder).toBeGreaterThan(budget.minutes * 60_000);
      expect(job.timeoutMs, finder).toBeLessThan(job.everyMs);
    }
    expect(
      Object.keys(
        sourceFinderJobs({
          data: {} as never,
          fetcher: vi.fn(),
          registry: boardConnectors(),
          log: { info: vi.fn(), warn: vi.fn() },
          index: true,
        }),
      ),
    ).toEqual([...SOURCE_FINDER_JOBS]);
  });

  it('the index finder has a switch of its own: without it the other two finders and the checker run alone', () => {
    const jobs = sourceFinderJobs({
      data: {} as never,
      fetcher: vi.fn(),
      registry: boardConnectors(),
      log: { info: vi.fn(), warn: vi.fn() },
    });
    expect(Object.keys(jobs)).toEqual(
      SOURCE_FINDER_JOBS.filter((j) => j !== 'source_finder.common_crawl'),
    );
  });

  it('the finders add exactly the index host to the worker egress list, and the crawler policy limits it (condition 4)', () => {
    expect(FINDER_INDEX_HOSTS).toEqual([COMMON_CRAWL_HOST]);
    for (const host of FINDER_INDEX_HOSTS) {
      expect(WORKER_EGRESS_HOSTS.filter((h) => h === host)).toEqual([host]);
      expect(CRAWL_POLICY.overrides[host]).toBeDefined();
    }
    // Every host the crawler policy singles out is on the egress list: the two never drift apart.
    expect(Object.keys(CRAWL_POLICY.overrides).sort()).toEqual([...FINDER_INDEX_HOSTS].sort());
    expect(WORKER_EGRESS_HOSTS.join(' ')).not.toMatch(
      /commoncrawl\.org(?!$)|linkedin|indeed|glassdoor/u,
    );
    expect(WORKER_EGRESS_HOSTS.filter((h) => h.includes('commoncrawl'))).toEqual([
      COMMON_CRAWL_HOST,
    ]);
  });
});
