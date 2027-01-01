/**
 * T-821 (W3's condition on #855, docs/design/T-821.md D5): one person moves at most
 * DETAIL_REQUESTS_PER_WINDOW postings to the front of the detail queue in a window, however many
 * queue views they open. The count is the person's own row in detail_request_windows.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Database } from './client.js';
import {
  DETAIL_REQUEST_WINDOW_MINUTES,
  DETAIL_REQUESTS_PER_VIEW,
  DETAIL_REQUESTS_PER_WINDOW,
  requestPostingDetails,
} from './detail-requests.js';
import { withUserTx } from './tx.js';
import {
  asRole,
  createTestDatabase,
  DATABASE_URL,
  loginDatabase,
  TEST_TERMS_FLAGS,
  type TestDatabase,
} from './__tests__/db.js';

describe.skipIf(DATABASE_URL === undefined)('T-821 detail requests of one person', () => {
  let tdb: TestDatabase;
  let db: Database;
  let boardId = '';
  let companyId = '';
  const one = async (text: string, args: unknown[] = []) =>
    (await tdb.pool.query<{ id: string }>(text, args)).rows[0]?.id ?? '';

  /** A user with one profile and `n` matched jobs whose details wait at priority 1. */
  const person = async (n: number): Promise<{ user: string; jobs: string[] }> => {
    const user = randomUUID();
    await tdb.pool.query('INSERT INTO users (id, workos_user_id, email) VALUES ($1, $2, $3)', [
      user,
      `w_${user}`,
      `${user}@x.test`,
    ]);
    const profile = await one(
      `INSERT INTO profiles (user_id, name, is_default, daily_cap, weekly_cap, fit_threshold)
       VALUES ($1, 'P', false, 10, 100, 70) RETURNING id`,
      [user],
    );
    const jobs: string[] = [];
    for (let i = 0; i < n; i += 1) {
      const job = await one(
        `INSERT INTO jobs (title, company_id, board_id, posted_at, first_seen_at, last_seen_at,
                           terms_flags, enrich_status)
         VALUES ('Job', $1, $2, now(), now(), now(), $3, 'done') RETURNING id`,
        [companyId, boardId, JSON.stringify(TEST_TERMS_FLAGS)],
      );
      await tdb.pool.query(
        `INSERT INTO matches (user_id, profile_id, job_id, score, status, lane, lane_reasons, policy_version)
         VALUES ($1, $2, $3, 90, 'scored', 'one_tap', ARRAY['form_not_checked'], 'lane-v1')`,
        [user, profile, job],
      );
      await tdb.pool.query(
        `INSERT INTO posting_detail_queue (job_id, board_id, crawl_lane, host_key, detail_ref,
           listing_hash, reason, state, priority, queued_at, claim_at, lease_seq)
         VALUES ($1, $2, 'ats_feed', 'greenhouse', '{"v":1,"slug":"s","id":"1"}', 'h', 'new',
                 'waiting', 1, now(), now(), nextval('posting_detail_lease_seq'))`,
        [job, boardId],
      );
      jobs.push(job);
    }
    return { user, jobs };
  };
  const atFront = async (jobs: readonly string[]) =>
    Number(
      (
        await tdb.pool.query<{ n: string }>(
          'SELECT count(*) AS n FROM posting_detail_queue WHERE job_id = ANY($1) AND priority = 0',
          [jobs],
        )
      ).rows[0]?.n,
    );
  /** One queue view after another, each asking for the next 20 postings. */
  const viewAll = async (user: string, jobs: readonly string[]) => {
    let moved = 0;
    for (let i = 0; i < jobs.length; i += DETAIL_REQUESTS_PER_VIEW)
      moved += await withUserTx(db, user, (tx) =>
        requestPostingDetails(tx, jobs.slice(i, i + DETAIL_REQUESTS_PER_VIEW)),
      );
    return moved;
  };

  beforeAll(async () => {
    tdb = await createTestDatabase();
    db = await loginDatabase(tdb, 'app');
    companyId = await one("INSERT INTO companies (name) VALUES ('Co') RETURNING id");
    boardId = await one(
      "INSERT INTO company_boards (ats, slug, confirmed_via) VALUES ('greenhouse', 'b', 'import') RETURNING id",
    );
  }, 60_000);
  afterAll(async () => {
    await tdb.drop();
  });

  it('a person moves no more than the limit in one window, whatever the number of views', async () => {
    const a = await person(DETAIL_REQUESTS_PER_WINDOW + 25);
    const b = await person(3);

    expect(await viewAll(a.user, a.jobs)).toBe(DETAIL_REQUESTS_PER_WINDOW);
    expect(await atFront(a.jobs)).toBe(DETAIL_REQUESTS_PER_WINDOW);
    // Asking again in the same window moves nothing more.
    expect(await viewAll(a.user, a.jobs)).toBe(0);
    expect(await atFront(a.jobs)).toBe(DETAIL_REQUESTS_PER_WINDOW);

    // Another person's requests are counted on their own row.
    expect(await viewAll(b.user, b.jobs)).toBe(3);

    // When the window has passed the count starts again.
    await tdb.pool.query(
      `UPDATE detail_request_windows SET window_start = now() - make_interval(mins => $2)
        WHERE user_id = $1`,
      [a.user, DETAIL_REQUEST_WINDOW_MINUTES],
    );
    expect(await viewAll(a.user, a.jobs)).toBe(25);
    expect(await atFront(a.jobs)).toBe(DETAIL_REQUESTS_PER_WINDOW + 25);
  }, 120_000);

  it('the best postings of a view go first when only part of the view still fits', async () => {
    const a = await person(6);
    await withUserTx(db, a.user, (tx) => requestPostingDetails(tx, a.jobs.slice(0, 1)));
    await tdb.pool.query('UPDATE detail_request_windows SET moved = $2 WHERE user_id = $1', [
      a.user,
      DETAIL_REQUESTS_PER_WINDOW - 2,
    ]);
    // The view lists its postings best first; ids are random, so id order is not that order.
    const view = [a.jobs[5], a.jobs[3], a.jobs[1], a.jobs[4]].map(String);
    expect(await withUserTx(db, a.user, (tx) => requestPostingDetails(tx, view))).toBe(2);
    expect(await atFront([view[0] ?? '', view[1] ?? ''])).toBe(2);
    expect(await atFront([view[2] ?? '', view[3] ?? ''])).toBe(0);
  });

  it('a view with nothing to move writes no count', async () => {
    const a = await person(2);
    await tdb.pool.query(
      "UPDATE posting_detail_queue SET state = 'given_up' WHERE job_id = ANY($1)",
      [a.jobs],
    );
    expect(await withUserTx(db, a.user, (tx) => requestPostingDetails(tx, a.jobs))).toBe(0);
    const rows = await tdb.pool.query('SELECT 1 FROM detail_request_windows WHERE user_id = $1', [
      a.user,
    ]);
    expect(rows.rows).toHaveLength(0);
  });

  it('two views of one person at once share the count', async () => {
    const a = await person(8);
    await withUserTx(db, a.user, (tx) => requestPostingDetails(tx, a.jobs.slice(0, 1)));
    await tdb.pool.query('UPDATE detail_request_windows SET moved = $2 WHERE user_id = $1', [
      a.user,
      DETAIL_REQUESTS_PER_WINDOW - 3,
    ]);
    const rest = a.jobs.slice(1);
    const moved = await Promise.all([
      withUserTx(db, a.user, (tx) => requestPostingDetails(tx, rest)),
      withUserTx(db, a.user, (tx) => requestPostingDetails(tx, [...rest].reverse())),
    ]);
    expect(moved[0] + moved[1]).toBe(3);
    expect(await atFront(a.jobs)).toBe(4);
  });

  it('a person reads and writes only their own count (RLS)', async () => {
    const a = await person(1);
    const b = await person(1);
    await withUserTx(db, a.user, (tx) => requestPostingDetails(tx, a.jobs));
    await withUserTx(db, b.user, (tx) => requestPostingDetails(tx, b.jobs));
    await asRole(tdb.pool, 'autopilot_app', a.user, async (c) => {
      const seen = await c.query<{ user_id: string }>('SELECT user_id FROM detail_request_windows');
      expect(seen.rows.map((r) => r.user_id)).toEqual([a.user]);
      const changed = await c.query('UPDATE detail_request_windows SET moved = 0');
      expect(changed.rowCount).toBe(1);
    });
    const other = await tdb.pool.query<{ moved: number }>(
      'SELECT moved FROM detail_request_windows WHERE user_id = $1',
      [b.user],
    );
    expect(other.rows[0]?.moved).toBe(1);
  });

  it('the count goes with the account', async () => {
    const a = await person(1);
    await withUserTx(db, a.user, (tx) => requestPostingDetails(tx, a.jobs));
    await tdb.pool.query('DELETE FROM matches WHERE user_id = $1', [a.user]);
    await tdb.pool.query('DELETE FROM profiles WHERE user_id = $1', [a.user]);
    await tdb.pool.query('DELETE FROM users WHERE id = $1', [a.user]);
    const rows = await tdb.pool.query('SELECT 1 FROM detail_request_windows WHERE user_id = $1', [
      a.user,
    ]);
    expect(rows.rows).toHaveLength(0);
  });
});
