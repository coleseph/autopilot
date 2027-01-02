/**
 * T-950 §D1, D4: the lane and host of a board are derived in the database (migration 0103: two SQL
 * functions behind a BEFORE INSERT trigger, also used by the backfill), so no insert can leave them
 * empty and no SQL calls TypeScript. packages/sources/src/core/lanes.ts is the same mapping for the
 * workers. This test proves the two agree for every registered connector, so adding a connector
 * without a migration that teaches the database its lane fails here.
 */
import {
  aggregatorConnectors,
  boardConnectors,
  createAdzunaConnector,
  hostKeyOf,
  laneOf,
  usajobsConnector,
  type SourceConnector,
} from '@autopilot/sources';
import { createTestDatabase, DATABASE_URL, type TestDatabase } from '@autopilot/db/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

function registeredAts(): string[] {
  const aggregators: SourceConnector[] = [
    ...aggregatorConnectors({ flags: () => true }),
    usajobsConnector,
    createAdzunaConnector({ appId: 'x', appKey: 'y' }),
  ];
  const boards = boardConnectors();
  const names = [
    'greenhouse',
    'lever',
    'ashby',
    'smartrecruiters',
    'recruitee',
    'workable',
    'teamtailor',
  ].filter((ats) => boards.forAts(ats) !== undefined);
  return [...new Set([...names, ...aggregators.map((c) => c.ats)])];
}

describe.skipIf(DATABASE_URL === undefined)('T-950 board lane and host (real Postgres)', () => {
  let tdb: TestDatabase;
  beforeAll(async () => {
    tdb = await createTestDatabase();
  });
  afterAll(async () => {
    await tdb.drop();
  });

  it('agrees with the TypeScript mapping for every registered connector', async () => {
    const ats = registeredAts();
    expect(ats.length).toBeGreaterThanOrEqual(12);
    for (const kind of [...ats, 'a_careers_page']) {
      for (const url of [null, 'https://Jobs.Example.com/careers?x=1']) {
        const slug = 'Acme';
        const r = await tdb.pool.query<{ lane: string; host: string }>(
          'SELECT app_crawl_lane($1) AS lane, app_crawl_host_key($1, $2, $3) AS host',
          [kind, slug, url],
        );
        expect(r.rows[0], `${kind} ${String(url)}`).toEqual({
          lane: laneOf(kind),
          host: hostKeyOf({ ats: kind, slug, url }),
        });
      }
    }
  });

  it('fills both columns on every insert, however the board is inserted', async () => {
    const r = await tdb.pool.query<{ ats: string; crawl_lane: string; host_key: string }>(
      `INSERT INTO company_boards (ats, slug, url) VALUES
         ('greenhouse', 'acme', NULL),
         ('recruitee', 'Beta', NULL),
         ('teamtailor', 'Delta', NULL),
         ('the_muse', 'all', NULL),
         ('careers_page', 'gamma', 'https://careers.gamma.test/jobs')
       RETURNING ats, crawl_lane, host_key`,
    );
    expect(Object.fromEntries(r.rows.map((x) => [x.ats, [x.crawl_lane, x.host_key]]))).toEqual({
      greenhouse: ['ats_feed', 'boards-api.greenhouse.io'],
      recruitee: ['company_site', 'beta.recruitee.com'],
      teamtailor: ['company_site', 'delta.teamtailor.com'],
      the_muse: ['job_board', 'www.themuse.com'],
      careers_page: ['company_site', 'careers.gamma.test'],
    });
  });

  it('refuses a lane the design does not name', async () => {
    await expect(
      tdb.pool.query(
        "INSERT INTO company_boards (ats, slug, crawl_lane) VALUES ('lever', 'bad', 'fast_lane')",
      ),
    ).rejects.toThrow('company_boards_crawl_lane_known');
  });
});
