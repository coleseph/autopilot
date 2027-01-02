/**
 * T-950 §D2 and D6 on real Postgres 16: when a lane's next board comes due, the per-lane backlog
 * gauges, and the wake-up a new board sends. The unleased claim and record are not part of the
 * package's public surface (they write no board events), so no app can reach them.
 */
import { testTraceOrigin } from '@autopilot/contracts/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { laneBacklog, mostPausedHost, nextDueAt, notifyCrawlDue } from './crawl-lanes.js';
import { claimLeasedBoards, releaseBoardLease } from './crawl-lease.js';
import * as publicSurface from './index.js';
import { upsertBoards } from './registry.js';
import type { Tx } from './tx.js';
import {
  createTestDatabase,
  DATABASE_URL,
  loginDataAccess,
  type TestDatabase,
} from './__tests__/db.js';

const T0 = new Date('2027-01-05T10:00:00.000Z');
const minutes = (n: number): Date => new Date(T0.getTime() + n * 60_000);

describe('T-950 the package surface', () => {
  it('T-950 does not export the unleased claim or record, so apps cannot reach them', () => {
    // The real exports, so that a name which reaches index.ts through another file counts too.
    const names = Object.keys(publicSurface);
    expect(names).not.toContain('claimDueBoards');
    expect(names).not.toContain('recordBoardCheck');
    expect(names).toContain('claimLeasedBoards');
  });
});

describe.skipIf(DATABASE_URL === undefined)('T-950 lane queries (real Postgres)', () => {
  let tdb: TestDatabase;
  let data: Awaited<ReturnType<typeof loginDataAccess>>;
  const sys = <T>(fn: (tx: Tx) => Promise<T>): Promise<T> =>
    data.withSystemTx({ scope: 'discovery', reason: 'test', trace: testTraceOrigin() }, fn);
  beforeAll(async () => {
    tdb = await createTestDatabase();
    data = await loginDataAccess(tdb, 'worker', { max: 4 });
  });
  afterAll(async () => {
    await data.close();
    await tdb.drop();
  });
  beforeEach(async () => {
    await tdb.pool.query('DELETE FROM jobs');
    await tdb.pool.query('DELETE FROM company_boards');
  });
  const add = (ats: string, slug: string) =>
    tdb.pool.query('INSERT INTO company_boards (ats, slug) VALUES ($1, $2)', [ats, slug]);

  it('T-950 gives the due time of a lane, never earlier than a lease or a pause', async () => {
    expect(await sys((tx) => nextDueAt(tx, 'ats_feed', T0))).toBeNull();
    await add('greenhouse', 'a');
    await add('recruitee', 'b');
    // A board never checked is due at once: the time is in the past.
    const due = await sys((tx) => nextDueAt(tx, 'ats_feed', T0));
    expect(due && due.getTime()).toBeLessThanOrEqual(T0.getTime());
    expect(await sys((tx) => nextDueAt(tx, 'job_board', T0))).toBeNull();
    // Claimed under a 2-minute lease, the board is next due when the lease runs out.
    const [claimed] = await sys((tx) =>
      claimLeasedBoards(tx, {
        worker: 'w1',
        limit: 1,
        leaseSeconds: 120,
        lane: 'ats_feed',
        now: T0,
      }),
    );
    expect(claimed).toBeDefined();
    expect((await sys((tx) => nextDueAt(tx, 'ats_feed', T0)))?.getTime()).toBe(
      minutes(2).getTime(),
    );
    // Freed with a due time, that time is the next one.
    if (claimed === undefined) throw new Error('no board');
    await sys((tx) => releaseBoardLease(tx, claimed.lease, minutes(9)));
    expect((await sys((tx) => nextDueAt(tx, 'ats_feed', T0)))?.getTime()).toBe(
      minutes(9).getTime(),
    );
    // A pause pushes it out to the pause's end.
    await tdb.pool.query(
      "UPDATE company_boards SET paused_until = $1, paused_reason = 'bot_check' WHERE slug = 'a'",
      [minutes(60)],
    );
    expect((await sys((tx) => nextDueAt(tx, 'ats_feed', T0)))?.getTime()).toBe(
      minutes(60).getTime(),
    );
  });

  it('T-950 counts the due boards of each lane and how long the oldest has waited', async () => {
    await add('greenhouse', 'a');
    await add('lever', 'b');
    await add('recruitee', 'c');
    await tdb.pool.query("UPDATE company_boards SET due_at = $1 WHERE slug = 'a'", [minutes(-10)]);
    await tdb.pool.query("UPDATE company_boards SET due_at = $1 WHERE slug = 'b'", [minutes(-4)]);
    await tdb.pool.query("UPDATE company_boards SET due_at = $1 WHERE slug = 'c'", [minutes(30)]);
    const rows = await sys((tx) => laneBacklog(tx, T0));
    const by = Object.fromEntries(rows.map((r) => [r.lane, r]));
    expect(by['ats_feed']).toEqual({ lane: 'ats_feed', due: 2, oldestDueAgeS: 600 });
    expect(by['company_site']).toEqual({ lane: 'company_site', due: 0, oldestDueAgeS: 0 });
    // A leased board is not counted as waiting.
    await sys((tx) =>
      claimLeasedBoards(tx, { worker: 'w', limit: 1, leaseSeconds: 60, lane: 'ats_feed', now: T0 }),
    );
    const after = await sys((tx) => laneBacklog(tx, T0));
    expect(after.find((r) => r.lane === 'ats_feed')?.due).toBe(1);
  });

  it('T-950 counts a board that was never checked as due since it was added, without failing the gauge', async () => {
    // A board with no check and no due time used to make the query subtract from -infinity, which
    // stopped the gauge loop (and with it every lane) the first time a new board was registered.
    await add('greenhouse', 'fresh');
    await tdb.pool.query("UPDATE company_boards SET created_at = $1 WHERE slug = 'fresh'", [
      minutes(-20),
    ]);
    const rows = await sys((tx) => laneBacklog(tx, T0));
    expect(rows.find((r) => r.lane === 'ats_feed')).toEqual({
      lane: 'ats_feed',
      due: 1,
      oldestDueAgeS: 1200,
    });
  });

  it('T-950 sends crawl_due when boards are added to the registry', async () => {
    const got: number[] = [];
    const listener = await data.listenCrawlDue?.({ onReady: () => got.push(1) });
    const first = got.length;
    await sys((tx) =>
      upsertBoards(tx, [
        {
          company: 'Acme',
          normalizedName: 'acme',
          ats: 'greenhouse',
          slug: 'acme',
          discoveredVia: 'seed',
        },
      ]),
    );
    await new Promise((r) => setTimeout(r, 300));
    expect(got.length).toBeGreaterThan(first);
    await sys((tx) => notifyCrawlDue(tx));
    await listener?.close();
  });
  it('T-950 names the host with the most paused boards, and nothing when none is paused', async () => {
    expect(await sys((tx) => mostPausedHost(tx, T0))).toBeNull();
    for (const slug of ['a', 'b', 'c'])
      await tdb.pool.query(
        `INSERT INTO company_boards (ats, slug, url, paused_until, paused_reason, pause_count)
         VALUES ('generic', $1, 'https://careers.slow.test/jobs/' || $1, $2, 'bot_check', 1)`,
        [slug, minutes(60)],
      );
    await tdb.pool.query(
      `INSERT INTO company_boards (ats, slug, url, paused_until, paused_reason, pause_count)
       VALUES ('generic', 'd', 'https://other.test/jobs', $1, 'robots_disallowed', 1)`,
      [minutes(60)],
    );
    // A pause that has ended and a retired board do not count.
    await tdb.pool.query(
      `INSERT INTO company_boards (ats, slug, url, paused_until, paused_reason, pause_count)
       VALUES ('generic', 'e', 'https://other.test/jobs/e', $1, 'bot_check', 1)`,
      [minutes(-5)],
    );
    expect(await sys((tx) => mostPausedHost(tx, T0))).toEqual({
      hostKey: 'careers.slow.test',
      paused: 3,
    });
  });
});
