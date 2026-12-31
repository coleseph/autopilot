/**
 * T-828 part 3, real Postgres: the crawler page's numbers (D6). A seed with every kind of board
 * (healthy, failing, paused, retired, never read, a gap); the page's counts equal counts written in plain SQL
 * here, not through the code under test. Admins only.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { testTraceOrigin } from '@autopilot/contracts/testing';
import { writeCrawlMeasures } from './crawl-measures.js';
import { createDatabase, type Database } from './client.js';
import { withSupportTx } from './support.js';
import { withSystemTx } from './tx.js';
import {
  createTestDatabase,
  DATABASE_URL,
  loginDatabase,
  TEST_TERMS_FLAGS,
  type TestDatabase,
} from './__tests__/db.js';

const pgCode = (err: unknown) => (err as { cause?: { code?: string } }).cause?.code;

describe.skipIf(DATABASE_URL === undefined)(
  'T-828 AC 2: the crawler page reads what the database holds',
  () => {
    let tdb: TestDatabase;
    let worker: Database;
    const admin = randomUUID();
    const support = randomUUID();
    const trace = testTraceOrigin().traceId;
    const q = async <T extends Record<string, unknown>>(text: string, values: unknown[] = []) =>
      (await tdb.pool.query<T>(text, values)).rows;
    const as = <T>(who: string, fn: Parameters<typeof withSupportTx<T>>[2]) =>
      withSupportTx(createDatabase(tdb.pool), { staffId: who, traceId: trace }, fn);
    const count = async (text: string) => Number((await q<{ n: string }>(text))[0]?.n);

    async function board(slug: string, set: string, jobs = 0, listed: number | null = null) {
      const c = (
        await q<{ id: string }>(
          `INSERT INTO companies (name, normalized_name) VALUES ($1, $1) RETURNING id`,
          [slug],
        )
      )[0]?.id;
      const b = (
        await q<{ id: string }>(
          `INSERT INTO company_boards (company_id, ats, slug, listed_count, listing_complete, confirmed_via) VALUES ($1, 'greenhouse', $2, $3, true, 'import') RETURNING id`,
          [c, slug, listed],
        )
      )[0]?.id;
      if (set !== '') await q(`UPDATE company_boards SET ${set} WHERE id = $1`, [b]);
      for (let i = 0; i < jobs; i += 1)
        await q(
          `INSERT INTO jobs (title, company_id, board_id, terms_flags, external_id) VALUES ('E', $1, $2, $3::jsonb, $4)`,
          [c, b, JSON.stringify(TEST_TERMS_FLAGS), `${slug}-${i}`],
        );
      return b ?? '';
    }

    beforeAll(async () => {
      tdb = await createTestDatabase();
      worker = await loginDatabase(tdb, 'worker');
      await q(
        `INSERT INTO staff_users (id, auth_subject, email, role, disabled_at) VALUES
         ($1, 'cp-a', 'admin@corp.test', 'admin', NULL), ($2, 'cp-s', 'agent@corp.test', 'support', NULL)`,
        [admin, support],
      );
      await board('healthy', 'read_ok_at = now()', 4, 4);
      await board(
        'failing',
        "fail_reason = 'http_5xx', failing_since = now() - interval '2 days', read_ok_at = now() - interval '3 days'",
        6,
        6,
      );
      await board('gap', 'read_ok_at = now()', 2, 5);
      await board(
        'paused',
        "paused_until = now() + interval '2 days', paused_reason = 'bot_check', read_ok_at = now()",
        1,
        1,
      );
      await board('retired', 'retired_at = now()', 3, 3);
      await board('never', '', 0, null);
      await withSystemTx(
        worker,
        { scope: 'discovery', reason: 'test', trace: testTraceOrigin() },
        (tx) => writeCrawlMeasures(tx),
      );
    });
    afterAll(async () => {
      await tdb.drop();
    });

    it('T-828 AC 2: the counts of the page equal counts written in plain SQL', async () => {
      const rows = await as(admin, (tx) => tx.crawlMeasureRows(30));
      const r = rows.find((x) => x.ats === 'greenhouse');
      expect(r).toBeDefined();
      expect(r?.boardsActive).toBe(
        await count(`SELECT count(*) AS n FROM company_boards WHERE retired_at IS NULL`),
      );
      expect(r?.boardsFailing).toBe(
        await count(
          `SELECT count(*) AS n FROM company_boards WHERE retired_at IS NULL AND fail_reason IS NOT NULL`,
        ),
      );
      expect(r?.boardsPaused).toBe(
        await count(
          `SELECT count(*) AS n FROM company_boards WHERE retired_at IS NULL AND paused_until > now()`,
        ),
      );
      expect(r?.boardsNeverRead).toBe(
        await count(
          `SELECT count(*) AS n FROM company_boards WHERE retired_at IS NULL AND read_ok_at IS NULL`,
        ),
      );
      expect(r?.jobsOpen).toBe(
        await count(
          `SELECT count(*) AS n FROM jobs j JOIN company_boards b ON b.id = j.board_id WHERE j.closed_at IS NULL AND b.retired_at IS NULL`,
        ),
      );
    });

    it('T-828 AC 2: failing boards by reason, the worst boards and the backlogs', async () => {
      expect(await as(admin, (tx) => tx.crawlFailReasons())).toMatchObject([
        { ats: 'greenhouse', reason: 'http_5xx', boards: 1 },
      ]);
      const worst = await as(admin, (tx) => tx.crawlWorstBoards(50));
      const bySlug = async (id: string) =>
        (await q<{ slug: string }>('SELECT slug FROM company_boards WHERE id = $1', [id]))[0]?.slug;
      const named = await Promise.all(
        worst.map(async (w) => [await bySlug(w.boardId), w.state, w.affected]),
      );
      // The paused, the retired and the never-read board with no jobs affect nothing.
      expect(named).toEqual([
        ['failing', 'failing', 6],
        ['gap', 'below_coverage', 3],
      ]);
      const back = await as(admin, (tx) => tx.crawlBacklogs());
      expect(back.find((b) => b.what === 'details_waiting')?.n).toBe(0);
    });

    it('T-828 AC 2: support staff are refused every read', async () => {
      for (const read of [
        (tx: Parameters<Parameters<typeof as>[1]>[0]) => tx.crawlMeasureRows(30),
        (tx: Parameters<Parameters<typeof as>[1]>[0]) => tx.crawlFailReasons(),
        (tx: Parameters<Parameters<typeof as>[1]>[0]) => tx.crawlWorstBoards(5),
        (tx: Parameters<Parameters<typeof as>[1]>[0]) => tx.crawlBacklogs(),
      ])
        await expect(as(support, async (tx) => read(tx))).rejects.toSatisfy(
          (e) => pgCode(e) === '42501',
        );
    });
  },
);
