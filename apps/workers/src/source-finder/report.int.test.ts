/**
 * T-971 part 4 on real Postgres. AC 4: seeded candidates across finders and reasons, and accepted
 * boards that later retired, give a report with the expected added, rejected-by-reason and
 * dead-share figures; a finder over the line two weeks running raises the ticket line.
 */
import { type DataAccess } from '@autopilot/db';
import {
  createTestDatabase,
  DATABASE_URL,
  loginDataAccess,
  type TestDatabase,
} from '@autopilot/db/testing';
import { originIt } from '@autopilot/observability/testing';
import { afterAll, beforeAll, describe, expect, it as vitestIt } from 'vitest';
import { runWeeklyReport } from './report.js';

const it = originIt(vitestIt);
const WEEK = '2026-12-21';
const IN_WEEK = '2026-12-23T12:00:00Z';
const NOW = new Date('2026-12-28T06:00:00Z');

describe.skipIf(DATABASE_URL === undefined)(
  'the source finder weekly report (T-971, real Postgres)',
  () => {
    let tdb: TestDatabase;
    let data: DataAccess;
    let n = 0;

    const decided = async (
      finder: string,
      status: 'rejected' | 'duplicate',
      reason: string,
      at = IN_WEEK,
    ) => {
      n += 1;
      await tdb.pool.query(
        `INSERT INTO source_candidates (source_key, url, finder, status, reason, decided_at, next_check_at)
       VALUES ($1, $2, $3, $4, $5, $6, NULL)`,
        [
          `ats:lever:r${String(n)}`,
          `https://jobs.lever.co/r${String(n)}`,
          finder,
          status,
          reason,
          at,
        ],
      );
    };
    /** An accepted candidate and its board; `dead` retires the board afterwards. */
    const accepted = async (finder: string, at: string, dead: boolean) => {
      n += 1;
      const slug = `a${String(n)}`;
      const board = await tdb.pool.query<{ id: string }>(
        `INSERT INTO company_boards (ats, slug, discovered_via, retired_at)
       VALUES ('lever', $1, $2, $3) RETURNING id`,
        [slug, finder, dead ? '2026-12-27T00:00:00Z' : null],
      );
      await tdb.pool.query(
        `INSERT INTO source_candidates (source_key, url, finder, status, board_id, decided_at, next_check_at)
       VALUES ($1, $2, $3, 'accepted', $4, $5, NULL)`,
        [`ats:lever:${slug}`, `https://jobs.lever.co/${slug}`, finder, board.rows[0]?.id, at],
      );
      return board.rows[0]?.id ?? '';
    };
    const logger = () => {
      const lines: Record<string, unknown>[] = [];
      const push = (_message: string, fields?: Record<string, unknown>) =>
        void lines.push(fields ?? {});
      return { lines, log: { info: push, warn: push } };
    };

    beforeAll(async () => {
      tdb = await createTestDatabase();
      data = await loginDataAccess(tdb, 'worker', { max: 4 });
    });
    afterAll(async () => {
      await data.close();
      await tdb.drop();
    });

    it('T-971 AC 4: the report counts added, rejected by reason, duplicates and the dead share, and raises the ticket after two bad weeks', async () => {
      // This week: homepage adds 3, the index adds 1; rejections by reason; two duplicates.
      await accepted('homepage', IN_WEEK, false);
      await accepted('homepage', IN_WEEK, false);
      const live = await accepted('common_crawl', IN_WEEK, false);
      await decided('homepage', 'rejected', 'no_jobs');
      await decided('homepage', 'rejected', 'no_jobs');
      await decided('homepage', 'rejected', 'robots_disallowed');
      await decided('common_crawl', 'rejected', 'not_live');
      await decided('posting_link', 'rejected', 'forbidden_host');
      await decided('common_crawl', 'duplicate', `same_jobs_as:${live}`);
      await decided('homepage', 'duplicate', `same_jobs_as:${live}`);
      // Outside the week: counted in no weekly figure.
      await decided('homepage', 'rejected', 'no_jobs', '2026-12-28T00:00:00Z');
      await decided('homepage', 'rejected', 'no_jobs', '2026-12-20T23:59:59Z');
      // The last 90 days: homepage has 12 boards, 7 dead (two accepted boards that later retired are
      // among them); the index has 10, 1 dead. A board accepted 100 days ago is not counted.
      await accepted('homepage', IN_WEEK, true);
      for (let i = 0; i < 9; i += 1) await accepted('homepage', '2026-11-10T00:00:00Z', i < 6);
      for (let i = 0; i < 9; i += 1) await accepted('common_crawl', '2026-11-10T00:00:00Z', i < 1);
      await accepted('homepage', '2026-09-15T00:00:00Z', true);
      // A failing board counts as dead too.
      await tdb.pool.query(
        "UPDATE company_boards SET health = 'failing', failure_count = 5 WHERE id = $1",
        [live],
      );
      // Budget use: two index runs in the week, one before it.
      await tdb.pool.query(
        `INSERT INTO source_finder_runs (finder, requests, bytes, started_at, stopped_at, stop_reason) VALUES
         ('common_crawl', 200, 4000000, '2026-12-22T01:00:00Z', '2026-12-22T01:10:00Z', 'requests'),
         ('common_crawl', 120, 1000000, '2026-12-23T01:00:00Z', '2026-12-23T01:05:00Z', 'done'),
         ('common_crawl', 999, 9999999, '2026-12-19T01:00:00Z', '2026-12-19T01:05:00Z', 'done')`,
      );

      const first = logger();
      const figures = await runWeeklyReport({ data, log: first.log, now: () => NOW });
      expect(figures).toEqual({
        weekStart: WEEK,
        added: { common_crawl: 1, homepage: 3 },
        rejected: {
          common_crawl: { not_live: 1 },
          homepage: { no_jobs: 2, robots_disallowed: 1 },
          posting_link: { forbidden_host: 1 },
        },
        duplicates: 2,
        moved: 0,
        dead: {
          common_crawl: { accepted: 10, dead: 2 },
          homepage: { accepted: 12, dead: 7 },
        },
        budget: {
          common_crawl: {
            runs: 2,
            requests: 320,
            bytes: 5_000_000,
            maxRequests: 200,
            maxBytes: 4_000_000,
          },
        },
      });
      const stored = await tdb.pool.query<{ week: string; figures: unknown }>(
        'SELECT week_start::text AS week, figures FROM source_finder_reports',
      );
      expect(stored.rows).toEqual([{ week: WEEK, figures }]);
      // The log lines carry a finder, an outcome and numbers, and nothing else.
      expect(first.lines).toContainEqual({
        event: 'source_finder.weekly',
        component: 'homepage',
        outcome: 'rejected:no_jobs',
        count: 2,
      });
      expect(first.lines).toContainEqual({
        event: 'source_finder.weekly',
        component: 'homepage',
        outcome: 'dead',
        count: 7,
        ratio: 7 / 12,
      });
      for (const line of first.lines) {
        expect(
          Object.keys(line).every((k) =>
            ['event', 'component', 'outcome', 'count', 'ratio'].includes(k),
          ),
        ).toBe(true);
      }
      // One bad week is no ticket.
      expect(first.lines.some((l) => l.event === 'source_finder.dead_share_high')).toBe(false);

      // Running it again the same week replaces the row; nothing doubles.
      await runWeeklyReport({
        data,
        log: logger().log,
        now: () => new Date('2026-12-30T06:00:00Z'),
      });
      expect((await tdb.pool.query('SELECT 1 FROM source_finder_reports')).rowCount).toBe(1);

      // The next week homepage is still over half dead: the ticket line, for that finder only.
      const second = logger();
      await runWeeklyReport({ data, log: second.log, now: () => new Date('2027-01-04T06:00:00Z') });
      expect(second.lines.filter((l) => l.event === 'source_finder.dead_share_high')).toEqual([
        { event: 'source_finder.dead_share_high', component: 'homepage', ratio: 7 / 12 },
      ]);
      expect((await tdb.pool.query('SELECT 1 FROM source_finder_reports')).rowCount).toBe(2);
    });
  },
);
