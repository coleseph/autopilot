/**
 * T-821 D5 on real Postgres 16: the cost of a detail claim, and of the pass that moves wanted
 * details to the front, is tested at size, not assumed. 300,000 waiting rows on 9,000 boards; each
 * case asserts the table and index blocks the statement touched (from pg_statio, whatever plan the
 * database chose) under a fixed ceiling.
 */
import { testTraceOrigin } from '@autopilot/contracts/testing';
import { sql } from 'drizzle-orm';
import type { PoolClient } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { claimDetailBatch } from './crawl-detail-claim.js';
import { promoteWantedDetails } from './crawl-detail-gauges.js';
import { holdHost } from './crawl-hold.js';
import type { Tx } from './tx.js';
import {
  createTestDatabase,
  DATABASE_URL,
  loginDataAccess,
  TEST_TERMS_FLAGS,
  type TestDatabase,
} from './__tests__/db.js';

const T0 = new Date('2027-01-05T10:00:00.000Z');
const hours = (n: number): Date => new Date(T0.getTime() + n * 3_600_000);
const GREENHOUSE = 'boards-api.greenhouse.io';
const LEVER = 'api.lever.co';
/** Blocks one claim may touch, whatever is in its way. A full pass over the queue is over 5,000. */
const CLAIM_CEILING = 600;
/** Blocks one pass of the wanted-first walk may touch: a window of 1,000 rows and their lookups. */
const PROMOTE_CEILING = 4_000;

describe.skipIf(DATABASE_URL === undefined)(
  'T-821 detail claim cost at size (real Postgres)',
  () => {
    let tdb: TestDatabase;
    let data: Awaited<ReturnType<typeof loginDataAccess>>;
    /** One connection for everything the test sets up, so its block counters can be flushed. */
    let admin: PoolClient;
    const sys = <T>(fn: (tx: Tx) => Promise<T>): Promise<T> =>
      data.withSystemTx({ scope: 'discovery', reason: 'test', trace: testTraceOrigin() }, fn);
    const n = async (text: string, args: unknown[] = []): Promise<number> =>
      Number((await admin.query<{ n: string }>(text, args)).rows[0]?.n ?? 0);

    const blocks = (): Promise<number> =>
      n(`SELECT sum(coalesce(heap_blks_read, 0) + coalesce(heap_blks_hit, 0)
                + coalesce(idx_blks_read, 0) + coalesce(idx_blks_hit, 0))::text AS n
         FROM pg_statio_user_tables
        WHERE relname IN ('posting_detail_queue', 'company_boards', 'crawl_host_holds', 'jobs',
                          'applications', 'profile_titles', 'profiles', 'users')`);
    const settle = (): Promise<void> => new Promise((r) => setTimeout(r, 150));
    /**
     * The blocks `fn` touched. pg_statio counts every backend, so both connections that exist
     * here (the worker's one, and the test's own) flush what they have pending before the
     * measurement, and autovacuum is off for the tables.
     */
    const cost = async <T>(fn: (tx: Tx) => Promise<T>): Promise<{ out: T; blocks: number }> => {
      await admin.query('SELECT pg_stat_force_next_flush()');
      await sys((tx) => tx.execute(sql`SELECT pg_stat_force_next_flush()`));
      await settle();
      const before = await blocks();
      const out = await sys(async (tx) => {
        await tx.execute(sql`SELECT pg_stat_force_next_flush()`);
        return fn(tx);
      });
      await settle();
      return { out, blocks: (await blocks()) - before };
    };
    const claim = (now: Date, skipHosts: string[] = []) =>
      cost((tx) =>
        claimDetailBatch(tx, {
          lane: 'ats_feed',
          worker: 'w1',
          leaseSeconds: 120,
          limit: 10,
          now,
          skipHosts,
        }),
      );
    const reset = async (): Promise<void> => {
      await admin.query('DELETE FROM crawl_host_holds');
      await admin.query(
        `UPDATE posting_detail_queue SET lease_until = NULL, leased_by = NULL
        WHERE lease_until IS NOT NULL`,
      );
    };

    beforeAll(async () => {
      tdb = await createTestDatabase();
      data = await loginDataAccess(tdb, 'worker', { max: 1 });
      admin = await tdb.pool.connect();
      for (const table of ['posting_detail_queue', 'jobs', 'company_boards', 'applications'])
        await admin.query(`ALTER TABLE ${table} SET (autovacuum_enabled = false)`);
      // 9,000 boards, half on each of two hosts; one Greenhouse board has 5,000 postings.
      await admin.query(
        `INSERT INTO company_boards (ats, slug)
       SELECT CASE WHEN g <= 4500 THEN 'greenhouse' ELSE 'lever' END, 'b' || g
         FROM generate_series(1, 9000) g`,
      );
      await admin.query(
        `INSERT INTO jobs (title, terms_flags, board_id, external_id)
       SELECT 'Engineer', $1::jsonb, b.id, b.slug || '-' || g
         FROM company_boards b
         CROSS JOIN LATERAL generate_series(1, CASE WHEN b.slug = 'b1' THEN 5000
                                                    WHEN b.ats = 'greenhouse' THEN 32
                                                    ELSE 34 END) g`,
        [JSON.stringify(TEST_TERMS_FLAGS)],
      );
      // Every Greenhouse row is older than every Lever row, so Greenhouse is the front of the queue.
      await admin.query(
        `INSERT INTO posting_detail_queue
         (job_id, board_id, crawl_lane, host_key, detail_ref, listing_hash, reason, priority,
          queued_at, claim_at, lease_seq)
       SELECT j.id, b.id, b.crawl_lane, b.host_key, '{"v":1}'::jsonb, 'h', 'new', 1, t.at, t.at,
              nextval('posting_detail_lease_seq')
         FROM jobs j JOIN company_boards b ON b.id = j.board_id
         CROSS JOIN LATERAL (SELECT $1::timestamptz
           - CASE WHEN b.ats = 'greenhouse' THEN interval '10 days' ELSE interval '1 day' END
           + random() * interval '12 hours' AS at) t`,
        [T0],
      );
      await admin.query('ANALYZE');
    }, 600_000);
    afterAll(async () => {
      admin.release();
      await data.close();
      await tdb.drop();
    });

    it('holds 300,000 waiting rows on 9,000 boards, about half of them on the front host', async () => {
      expect(await n('SELECT count(*)::text AS n FROM company_boards')).toBe(9_000);
      expect(
        await n('SELECT count(*)::text AS n FROM posting_detail_queue'),
      ).toBeGreaterThanOrEqual(300_000);
      expect(
        await n('SELECT count(*)::text AS n FROM posting_detail_queue WHERE host_key = $1', [
          GREENHOUSE,
        ]),
      ).toBeGreaterThanOrEqual(148_000);
    });

    it('a plain claim is cheap', async () => {
      await reset();
      const got = await claim(T0);
      expect(got.out?.board.hostKey).toBe(GREENHOUSE);
      expect(got.out?.items).toHaveLength(10);
      expect(got.blocks).toBeLessThan(CLAIM_CEILING);
    });

    it('the front 150,000 rows belong to a held host: the claim goes to the next host', async () => {
      await reset();
      await sys((tx) =>
        holdHost(tx, {
          hostKey: GREENHOUSE,
          until: hours(1),
          reason: 'hourly_cap',
          setBy: 'test',
          now: T0,
        }),
      );
      const got = await claim(T0);
      expect(got.out?.board.hostKey).toBe(LEVER);
      expect(got.blocks).toBeLessThan(CLAIM_CEILING);
    });

    it('a host the worker is told to skip (at its share, or short of budget) costs the same', async () => {
      await reset();
      const got = await claim(T0, [GREENHOUSE]);
      expect(got.out?.board.hostKey).toBe(LEVER);
      expect(got.blocks).toBeLessThan(CLAIM_CEILING);
      // Both hosts closed: nothing to claim, and still no pass over the queue.
      const none = await claim(T0, [GREENHOUSE, LEVER]);
      expect(none.out).toBeNull();
      expect(none.blocks).toBeLessThan(CLAIM_CEILING);
    });

    it('a board with 5,000 rows is in flight: the claim steps over all of them', async () => {
      await reset();
      // The big board holds the oldest rows of the queue, and one batch of it is leased.
      await admin.query(
        `UPDATE posting_detail_queue q SET claim_at = $1::timestamptz - interval '20 days'
         FROM company_boards b WHERE b.id = q.board_id AND b.slug = 'b1'`,
        [T0],
      );
      await admin.query(
        `UPDATE posting_detail_queue SET lease_until = $1, leased_by = 'other'
        WHERE job_id IN (SELECT q.job_id FROM posting_detail_queue q
                           JOIN company_boards b ON b.id = q.board_id
                          WHERE b.slug = 'b1' LIMIT 10)`,
        [hours(1)],
      );
      // The updates above left dead index entries; production's autovacuum removes them.
      await admin.query('VACUUM (ANALYZE) posting_detail_queue');
      const got = await claim(T0);
      expect(got.out).not.toBeNull();
      expect(got.out?.board.slug).not.toBe('b1');
      expect(got.blocks).toBeLessThan(CLAIM_CEILING);
    });

    it('the front rows are not due yet: the claim finds the first row that is', async () => {
      await reset();
      // Every Greenhouse row backed off into the future; the Lever rows are due.
      await admin.query(
        `UPDATE posting_detail_queue SET claim_at = $1 WHERE host_key = $2 AND priority = 1`,
        [hours(5), GREENHOUSE],
      );
      // And on Lever, the rows in front (priority 0) are in the future too.
      await admin.query(
        `UPDATE posting_detail_queue SET priority = 0, claim_at = $1
        WHERE job_id IN (SELECT job_id FROM posting_detail_queue WHERE host_key = $2 LIMIT 40000)`,
        [hours(5), LEVER],
      );
      // The updates above left dead index entries; production's autovacuum removes them.
      await admin.query('VACUUM (ANALYZE) posting_detail_queue');
      const got = await claim(T0);
      expect(got.out?.board.hostKey).toBe(LEVER);
      expect(got.blocks).toBeLessThan(CLAIM_CEILING);
    });

    it('moving wanted details to the front looks at one window, however long the queue is', async () => {
      await reset();
      const user = (
        await admin.query<{ id: string }>(
          `INSERT INTO users (id, workos_user_id, email)
           VALUES (gen_random_uuid(), 'wos_t821_cost', 't821-cost@example.test') RETURNING id`,
        )
      ).rows[0]?.id;
      // Applications under way on five of the first rows the pass will look at.
      await admin.query(
        `INSERT INTO applications (user_id, job_id, state, lane, ats)
         SELECT $1, q.job_id, 'queued', 'one_tap', 'greenhouse'
           FROM posting_detail_queue q WHERE q.priority > 0 ORDER BY q.job_id LIMIT 5`,
        [user],
      );
      await admin.query('ANALYZE');
      const first = await cost((tx) => promoteWantedDetails(tx, null));
      expect(first.out.moved).toBe(5);
      expect(first.out.next).not.toBeNull();
      expect(first.blocks).toBeLessThan(PROMOTE_CEILING);
      // The next window, where nothing is wanted, is no dearer; a pass never reads the queue.
      const second = await cost((tx) => promoteWantedDetails(tx, first.out.next));
      expect(second.out.moved).toBe(0);
      expect(second.out.next).not.toBe(first.out.next);
      expect(second.blocks).toBeLessThan(PROMOTE_CEILING);
    });
  },
);
