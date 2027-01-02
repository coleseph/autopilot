/**
 * T-963 board demand on real Postgres: a live saved search makes the boards of the jobs it covers
 * count as in demand for the crawler (`app_crawl_board_demand`), a paused or deleted one stops, a
 * board is listed for at most BOARDS_PER_SEARCH boards, and the listing is redone at most daily.
 */
import { randomUUID } from 'node:crypto';
import { testTraceOrigin } from '@autopilot/contracts/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  asRole,
  createTestDatabase,
  DATABASE_URL,
  loginDatabase,
  type TestDatabase,
} from './__tests__/db.js';
import { seedJobSearch } from './__tests__/seed-job-search.js';
import type { Database } from './client.js';
import { BOARDS_PER_SEARCH, dueBoardSearches, refreshSearchBoards } from './saved-search-boards.js';
import { withSystemTx } from './tx.js';

describe.skipIf(DATABASE_URL === undefined)('T-963 saved searches feed crawl demand', () => {
  let tdb: TestDatabase;
  let worker: Database;
  const U = randomUUID();
  let near = '';
  let far = '';
  const one = async (text: string, args: unknown[] = []): Promise<string> =>
    (await tdb.pool.query<{ id: string }>(text, args)).rows[0]?.id ?? '';
  const demand = (board: string) =>
    asRole(tdb.pool, 'autopilot_worker', null, async (c) => {
      await c.query("SELECT set_config('app.system_scope', 'discovery', true)");
      return (await c.query<{ d: boolean }>('SELECT app_crawl_board_demand($1) AS d', [board]))
        .rows[0]?.d;
    });
  const refresh = (now: Date) =>
    withSystemTx(
      worker,
      { scope: 'saved_search_match', reason: 'list boards', trace: testTraceOrigin() },
      async (tx) => {
        const due = await dueBoardSearches(tx, 100, now);
        for (const s of due) await refreshSearchBoards(tx, s, now);
        return due.length;
      },
    );
  const search = (filters: object) =>
    one(
      `INSERT INTO saved_searches (user_id, name, filters, seen_seq) VALUES ($1, 'n', $2::jsonb, 0) RETURNING id`,
      [U, JSON.stringify(filters)],
    );

  beforeAll(async () => {
    tdb = await createTestDatabase();
    worker = await loginDatabase(tdb, 'worker');
    await tdb.pool.query('INSERT INTO users (id, workos_user_id, email) VALUES ($1, $2, $3)', [
      U,
      'w_demand',
      'demand@ss.test',
    ]);
    await seedJobSearch(tdb.pool, { roles: 30, places: 10, companies: 5 });
    const board = (slug: string) =>
      one(
        "INSERT INTO company_boards (ats, slug, confirmed_via) VALUES ('greenhouse', $1, 'import') RETURNING id",
        [slug],
      );
    near = await board('t963-near');
    far = await board('t963-far');
    // Remote roles sit on the first board, the others on the second.
    await tdb.pool.query(
      `UPDATE jobs j SET board_id = CASE WHEN s.remote_type = 'remote' THEN $1::uuid ELSE $2::uuid END
         FROM job_search s WHERE s.primary_job_id = j.id`,
      [near, far],
    );
  });
  afterAll(async () => {
    await tdb.drop();
  });

  it('T-963 AC 1: a live search raises the demand of the boards it covers, and only those', async () => {
    expect(await demand(near)).toBe(false);
    const id = await search({ remote: ['remote'] });
    expect(await refresh(new Date())).toBe(1);
    expect(await demand(near)).toBe(true);
    expect(await demand(far)).toBe(false);
    await tdb.pool.query('DELETE FROM saved_searches WHERE id = $1', [id]);
  });

  it('T-963 AC 1: a paused search stops, a resumed one starts again, a deleted one stops', async () => {
    const id = await search({ remote: ['remote'] });
    await refresh(new Date());
    expect(await demand(near)).toBe(true);
    await tdb.pool.query('UPDATE saved_searches SET paused = true WHERE id = $1', [id]);
    expect(await demand(near)).toBe(false);
    await tdb.pool.query('UPDATE saved_searches SET paused = false WHERE id = $1', [id]);
    expect(await demand(near)).toBe(true);
    await tdb.pool.query('DELETE FROM saved_searches WHERE id = $1', [id]);
    expect(await demand(near)).toBe(false);
  });

  it('lists a search again only after a day, and drops boards it no longer covers', async () => {
    const id = await search({ remote: ['remote'] });
    const t0 = new Date();
    expect(await refresh(t0)).toBe(1);
    expect(await refresh(new Date(t0.getTime() + 3_600_000))).toBe(0);
    await tdb.pool.query(`UPDATE jobs SET closed_at = now() WHERE board_id = $1`, [near]);
    expect(await refresh(new Date(t0.getTime() + 25 * 3_600_000))).toBe(1);
    expect(await demand(near)).toBe(false);
    await tdb.pool.query(`UPDATE jobs SET closed_at = NULL WHERE board_id = $1`, [near]);
    await tdb.pool.query('DELETE FROM saved_searches WHERE id = $1', [id]);
  });

  it('puts at most the cap of boards in demand for one broad search', async () => {
    const id = await search({});
    await tdb.pool.query(
      `INSERT INTO company_boards (ats, slug, confirmed_via)
       SELECT 'greenhouse', 't963-extra-' || g, 'import' FROM generate_series(1, 30) g`,
    );
    await tdb.pool.query(
      `UPDATE jobs SET board_id = (SELECT id FROM company_boards WHERE slug = 't963-extra-' || (1 + (row_number_of % 30)))
         FROM (SELECT id AS jid, row_number() OVER () AS row_number_of FROM jobs) r WHERE jobs.id = r.jid`,
    );
    await refresh(new Date());
    const n = (
      await tdb.pool.query<{ n: string }>(
        'SELECT count(*)::text AS n FROM saved_search_boards WHERE search_id = $1',
        [id],
      )
    ).rows[0]?.n;
    expect(Number(n)).toBe(BOARDS_PER_SEARCH);
  });
});
