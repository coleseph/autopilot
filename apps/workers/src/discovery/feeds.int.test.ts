/**
 * T-951 on real Postgres: the aggregator readers (Hacker News, The Muse, Arbeitnow) run from the
 * same discovery tick as the ATS boards, with recorded-shape responses and no network. AC 1: each
 * reader writes through the shared upsert path and its source and licence note are stored; the
 * same tick run again stores no second copy.
 */
import { Readable } from 'node:stream';
import { type DataAccess } from '@autopilot/db';
import {
  createTestDatabase,
  DATABASE_URL,
  type TestDatabase,
  loginDataAccess,
} from '@autopilot/db/testing';
import {
  aggregatorHostPolicies,
  createDiscoveryRuntime,
  discoveryConnectors,
  type Transport,
} from '@autopilot/sources';
import { afterAll, beforeAll, describe, expect, it as vitestIt, vi } from 'vitest';
import { runLanes, type LaneEvent } from './lane-loop.js';
import { runDiscovery } from './tick.js';

import { originIt } from '@autopilot/observability/testing';

const it = originIt(vitestIt);

const HN_STORY = {
  hits: [{ objectID: '4242', title: 'Ask HN: Who is hiring? (December 2026)' }],
};
const HN_COMMENTS = {
  nbPages: 1,
  hits: [
    {
      objectID: '9001',
      parent_id: 4242,
      comment_text: 'Acme | Senior Backend Engineer | Austin, TX | REMOTE<p>We build things.',
      created_at_i: 1_766_000_000,
    },
  ],
};
const MUSE = {
  page_count: 1,
  results: [
    {
      id: 77,
      name: 'Product Designer',
      company: { name: 'Muse Co' },
      refs: { landing_page: 'https://www.themuse.com/jobs/museco/product-designer' },
    },
  ],
};
const ARBEITNOW = {
  data: [
    {
      slug: 'data-engineer-berlin-1',
      company_name: 'Nowhere GmbH',
      title: 'Data Engineer',
      url: 'https://www.arbeitnow.com/jobs/companies/nowhere/data-engineer-berlin-1',
    },
  ],
  links: { next: null },
};

function answer(href: string): unknown {
  const url = new URL(href);
  if (url.hostname === 'hn.algolia.com')
    return url.href.includes('author_whoishiring') ? HN_STORY : HN_COMMENTS;
  if (url.hostname === 'www.themuse.com') return MUSE;
  if (url.hostname === 'www.arbeitnow.com') return ARBEITNOW;
  throw new Error(`unexpected request ${href}`);
}

const transport: Transport = (req) =>
  Promise.resolve({
    status: 200,
    headers: { 'content-type': 'application/json' },
    body: Readable.from([Buffer.from(JSON.stringify(answer(req.url.href)))]),
  });

describe.skipIf(DATABASE_URL === undefined)(
  'aggregator readers in the discovery tick (T-951)',
  () => {
    let tdb: TestDatabase;
    let data: DataAccess;

    beforeAll(async () => {
      tdb = await createTestDatabase();
      data = await loginDataAccess(tdb, 'worker', { max: 4 });
    });
    afterAll(async () => {
      await data.close();
      await tdb.drop();
    });

    it('T-951 AC 1: each reader stores its jobs through the boards path with its source and licence note', async () => {
      const runtime = createDiscoveryRuntime({
        userAgent: 'AutopilotBot/0.1 (+https://autopilot.example/bot)',
        transport,
        resolve: () => Promise.resolve([{ address: '93.184.216.34', family: 4 }]),
        hostPolicy: { maxConcurrent: 4, minIntervalMs: 0 },
        hostOverrides: Object.fromEntries(
          Object.entries(aggregatorHostPolicies()).map(([h, p]) => [h, { ...p, minIntervalMs: 0 }]),
        ),
      });
      const registry = discoveryConnectors();
      const first = await runDiscovery(data, registry, runtime);
      expect(first).toMatchObject({ boards: 3, ok: 3, jobs: 3 });

      const jobs = await tdb.pool.query<{ source: string; licence: string; attribution: string }>(
        `SELECT s.key AS source, s.licence_note AS licence, j.terms_flags->>'attributionRequired' AS attribution
         FROM jobs j JOIN job_sources s ON s.id = j.source_id ORDER BY s.key`,
      );
      expect(jobs.rows.map((r) => r.source)).toEqual(['arbeitnow', 'hn_whos_hiring', 'the_muse']);
      for (const r of jobs.rows) {
        expect(r.licence.length).toBeGreaterThan(20);
        expect(r.attribution).toBe('true');
      }
      const boards = await tdb.pool.query<{ ats: string; slug: string; company_id: string | null }>(
        "SELECT ats, slug, company_id FROM company_boards WHERE discovered_via = 'feed' ORDER BY ats",
      );
      expect(boards.rows).toEqual([
        { ats: 'arbeitnow', slug: 'all', company_id: null },
        { ats: 'hn_whos_hiring', slug: 'latest', company_id: null },
        { ats: 'the_muse', slug: 'all', company_id: null },
      ]);

      // A second tick adds no feed board and no second copy of a job.
      await tdb.pool.query('UPDATE company_boards SET last_checked_at = NULL, due_at = NULL');
      await runDiscovery(data, registry, runtime);
      const count = await tdb.pool.query<{ n: string }>('SELECT count(*)::text AS n FROM jobs');
      expect(count.rows[0]?.n).toBe('3');
      const feedBoards = await tdb.pool.query<{ n: string }>(
        "SELECT count(*)::text AS n FROM company_boards WHERE discovered_via = 'feed'",
      );
      expect(feedBoards.rows[0]?.n).toBe('3');
    });

    function runtimeOf() {
      return createDiscoveryRuntime({
        userAgent: 'AutopilotBot/0.1 (+https://autopilot.example/bot)',
        transport,
        resolve: () => Promise.resolve([{ address: '93.184.216.34', family: 4 }]),
        hostPolicy: { maxConcurrent: 4, minIntervalMs: 0 },
        hostOverrides: Object.fromEntries(
          Object.entries(aggregatorHostPolicies()).map(([h, p]) => [h, { ...p, minIntervalMs: 0 }]),
        ),
      });
    }

    it('T-951 AC 1: the crawl role puts each feed board in the job_board lane and its loop claims and refreshes it', async () => {
      await tdb.pool.query('DELETE FROM jobs');
      await tdb.pool.query('DELETE FROM company_boards');
      const events: LaneEvent[] = [];
      const abort = new AbortController();
      const runtime = runtimeOf();
      const run = runLanes({
        data,
        registry: discoveryConnectors(),
        runtimeFor: () => runtime,
        worker: 'feeds-test',
        lanes: ['job_board'],
        gaugeEveryMs: 0,
        companyPagesEveryMs: 0,
        signal: abort.signal,
        onEvent: (e) => events.push(e),
      });
      await vi.waitFor(
        () => {
          expect(events.filter((e) => e.kind === 'refresh')).toHaveLength(3);
        },
        { timeout: 20_000 },
      );
      abort.abort();
      await run;
      const rows = await tdb.pool.query<{ ats: string; crawl_lane: string; health: string }>(
        "SELECT ats, crawl_lane, health FROM company_boards WHERE discovered_via = 'feed' ORDER BY ats",
      );
      expect(rows.rows.map((r) => [r.ats, r.crawl_lane])).toEqual([
        ['arbeitnow', 'job_board'],
        ['hn_whos_hiring', 'job_board'],
        ['the_muse', 'job_board'],
      ]);
      expect(rows.rows.every((r) => r.health === 'ok')).toBe(true);
    });

    it('T-951 AC 1: a reader whose flag is off has its feed board retired, and back on revives it', async () => {
      const off = discoveryConnectors({
        flags: (f) => (f === 'source_the_muse' ? false : undefined),
      });
      await runDiscovery(data, off, runtimeOf());
      const state = async () =>
        (
          await tdb.pool.query<{ ats: string; retired: boolean }>(
            "SELECT ats, retired_at IS NOT NULL AS retired FROM company_boards WHERE discovered_via = 'feed' ORDER BY ats",
          )
        ).rows;
      expect((await state()).find((r) => r.ats === 'the_muse')?.retired).toBe(true);
      expect((await state()).find((r) => r.ats === 'arbeitnow')?.retired).toBe(false);
      await runDiscovery(data, discoveryConnectors(), runtimeOf());
      expect((await state()).every((r) => !r.retired)).toBe(true);
    });
  },
);
