/**
 * CO-16 part 1 (TM-DSC-02), real Postgres: a report is one row per user per job under RLS, the
 * trigger counts distinct reporters and flags the posting at the third, a report hides the posting
 * from that user's queue only, and the app role cannot write the flag table itself.
 */
import { randomUUID } from 'node:crypto';
import type { PostingReportReason } from '@autopilot/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Database } from './client.js';
import { postingFlag, reportPosting, userKnowsJob } from './posting-reports.js';
import { loadQueueCandidates } from './queue.js';
import { withUserTx } from './tx.js';
import {
  asRole,
  createTestDatabase,
  DATABASE_URL,
  sqlState,
  TEST_TERMS_FLAGS,
  type TestDatabase,
  loginDatabase,
} from './__tests__/db.js';

describe.skipIf(DATABASE_URL === undefined)('CO-16 posting reports', () => {
  let tdb: TestDatabase;
  const users = [
    randomUUID(),
    randomUUID(),
    randomUUID(),
    randomUUID(),
    randomUUID(),
    randomUUID(),
  ] as const;
  // a..d are established accounts (CO-26); e and f are new.
  const [a, b, c, d, e, f] = users;
  const profiles = new Map<string, string>();
  let appDb: Database;
  const db = () => appDb;

  const q = async <T extends Record<string, unknown>>(text: string, values: unknown[] = []) =>
    (await tdb.pool.query<T>(text, values)).rows;

  async function job(title: string): Promise<string> {
    const rows = await q<{ id: string }>(
      'INSERT INTO jobs (title, terms_flags) VALUES ($1, $2) RETURNING id',
      [title, JSON.stringify(TEST_TERMS_FLAGS)],
    );
    return rows[0]?.id as string;
  }

  async function match(user: string, jobId: string, score = 80): Promise<string> {
    const rows = await q<{ id: string }>(
      `INSERT INTO matches (user_id, profile_id, job_id, score, status, policy_version)
       VALUES ($1, $2, $3, $4, 'scored', 'p1') RETURNING id`,
      [user, profiles.get(user), jobId, score],
    );
    return rows[0]?.id as string;
  }

  const report = (
    user: string,
    jobId: string,
    reason: PostingReportReason = 'scam',
    note: string | null = null,
  ) => withUserTx(db(), user, (tx) => reportPosting(tx, { userId: user, jobId, reason, note }));

  beforeAll(async () => {
    tdb = await createTestDatabase();
    appDb = await loginDatabase(tdb, 'app');
    for (const [i, id] of users.entries()) {
      await tdb.pool.query('INSERT INTO users (id, workos_user_id, email) VALUES ($1, $2, $3)', [
        id,
        `wos_report_${String(i)}`,
        `report${String(i)}@example.test`,
      ]);
      const p = await q<{ id: string }>(
        "INSERT INTO profiles (user_id, name) VALUES ($1, 'P') RETURNING id",
        [id],
      );
      profiles.set(id, p[0]?.id as string);
    }
    for (const id of [a, b, c, d]) {
      // Established = first observation older than 14 days and at least 10 observations.
      await tdb.pool.query(
        `INSERT INTO question_observations (user_id, ats, method, created_at)
         SELECT $1, 'greenhouse', 'lexicon', now() - interval '30 days' + n * interval '1 hour'
         FROM generate_series(1, 10) n`,
        [id],
      );
    }
  });
  afterAll(async () => {
    await tdb.drop();
  });

  it('records one report per user per job and keeps the first reason', async () => {
    const j = await job('Once');
    expect(await report(a, j, 'scam', 'asked for a fee')).toBe(true);
    expect(await report(a, j, 'other')).toBe(false);
    const rows = await q<{ reason: string; note: string | null }>(
      'SELECT reason, note FROM posting_reports WHERE user_id = $1 AND job_id = $2',
      [a, j],
    );
    expect(rows).toEqual([{ reason: 'scam', note: 'asked for a fee' }]);
    expect(await withUserTx(db(), a, (tx) => postingFlag(tx, j))).toEqual({
      count: 1,
      flagged: false,
    });
  });

  it('flags the posting at the third distinct user, not before, and a repeat does not count', async () => {
    const j = await job('Three');
    await report(a, j);
    await report(a, j);
    await report(b, j, 'fake_company');
    const two = await q<{ report_count: number; flagged_at: Date | null }>(
      'SELECT report_count, flagged_at FROM posting_report_flags WHERE job_id = $1',
      [j],
    );
    expect(two[0]?.report_count).toBe(2);
    expect(two[0]?.flagged_at).toBeNull();
    await report(c, j, 'asks_for_payment');
    const three = await q<{ report_count: number; flagged_at: Date | null }>(
      'SELECT report_count, flagged_at FROM posting_report_flags WHERE job_id = $1',
      [j],
    );
    expect(three[0]?.report_count).toBe(3);
    expect(three[0]?.flagged_at).not.toBeNull();
    const at = three[0]?.flagged_at;
    await report(d, j);
    const four = await q<{ report_count: number; flagged_at: Date | null }>(
      'SELECT report_count, flagged_at FROM posting_report_flags WHERE job_id = $1',
      [j],
    );
    expect(four[0]?.report_count).toBe(4);
    expect(four[0]?.flagged_at).toEqual(at);
    // Flagging never deletes the posting.
    expect(await q('SELECT 1 FROM jobs WHERE id = $1', [j])).toHaveLength(1);
  });

  it('two new accounts and one established account do not flag; three established accounts do', async () => {
    const j = await job('Sybil');
    await report(e, j);
    await report(f, j);
    await report(a, j);
    const row = () =>
      q<{ report_count: number; established_count: number; flagged_at: Date | null }>(
        'SELECT report_count, established_count, flagged_at FROM posting_report_flags WHERE job_id = $1',
        [j],
      );
    expect((await row())[0]).toMatchObject({
      report_count: 3,
      established_count: 1,
      flagged_at: null,
    });
    await report(b, j);
    expect((await row())[0]).toMatchObject({
      report_count: 4,
      established_count: 2,
      flagged_at: null,
    });
    await report(c, j);
    const done = (await row())[0];
    expect(done).toMatchObject({ report_count: 5, established_count: 3 });
    expect(done?.flagged_at).not.toBeNull();
  });

  it('still hides the posting for a new account whose report does not count toward the flag', async () => {
    const j = await job('New account');
    const m = await match(e, j);
    await report(e, j);
    const status = await q<{ status: string }>('SELECT status FROM matches WHERE id = $1', [m]);
    expect(status[0]?.status).toBe('skipped');
    const flags = await q<{ established_count: number }>(
      'SELECT established_count FROM posting_report_flags WHERE job_id = $1',
      [j],
    );
    expect(flags[0]?.established_count).toBe(0);
  });

  it('lets the definer read only the caller own observations, and none when no user is set', async () => {
    const client = await tdb.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query('SET LOCAL ROLE autopilot_migrator');
      const none = await client.query('SELECT user_id FROM question_observations');
      expect(none.rows).toHaveLength(0);
      await client.query("SELECT set_config('app.user_id', $1, true)", [a]);
      const own = await client.query<{ user_id: string }>(
        'SELECT user_id FROM question_observations',
      );
      expect(own.rows).toHaveLength(10);
      expect(new Set(own.rows.map((r) => r.user_id))).toEqual(new Set([a]));
    } finally {
      await client.query('ROLLBACK');
      client.release();
    }
  });

  it('hides the posting from the reporter only', async () => {
    const j = await job('Hidden');
    await match(a, j, 90);
    await match(b, j, 85);
    await report(a, j);
    const now = new Date();
    const forA = await withUserTx(db(), a, (tx) =>
      loadQueueCandidates(tx, a, profiles.get(a) as string, now),
    );
    const forB = await withUserTx(db(), b, (tx) =>
      loadQueueCandidates(tx, b, profiles.get(b) as string, now),
    );
    expect(forA.map((r) => r.jobId)).not.toContain(j);
    expect(forB.map((r) => r.jobId)).toContain(j);
    const mine = await q<{ status: string; skip_reason: string }>(
      'SELECT status, skip_reason FROM matches WHERE user_id = $1 AND job_id = $2',
      [a, j],
    );
    expect(mine).toEqual([{ status: 'skipped', skip_reason: 'other' }]);
    // A match created after the report (a new rescoring) is still kept out of the queue.
    const late = await job('Late');
    await report(c, late);
    await match(c, late, 99);
    const forC = await withUserTx(db(), c, (tx) =>
      loadQueueCandidates(tx, c, profiles.get(c) as string, now),
    );
    expect(forC.map((r) => r.jobId)).not.toContain(late);
  });

  it('knows a job only when the user has a match or an application for it', async () => {
    const j = await job('Known');
    await match(a, j);
    expect(await withUserTx(db(), a, (tx) => userKnowsJob(tx, a, j))).toBe(true);
    expect(await withUserTx(db(), b, (tx) => userKnowsJob(tx, b, j))).toBe(false);
  });

  it('isolates reports per user (RLS) and refuses another user as the owner', async () => {
    const j = await job('Isolated');
    await report(a, j);
    await asRole(tdb.pool, 'autopilot_app', b, async (cl) => {
      expect(
        (await cl.query('SELECT 1 FROM posting_reports WHERE job_id = $1', [j])).rowCount,
      ).toBe(0);
      expect(
        await sqlState(
          cl,
          "INSERT INTO posting_reports (user_id, job_id, reason) VALUES ($1, $2, 'scam')",
          [a, j],
        ),
      ).toBe('42501');
    });
  });

  it('refuses a reason outside the list and a note over 500 characters', async () => {
    const j = await job('Checks');
    await asRole(tdb.pool, 'autopilot_app', a, async (cl) => {
      expect(
        await sqlState(
          cl,
          "INSERT INTO posting_reports (user_id, job_id, reason) VALUES ($1, $2, 'spam')",
          [a, j],
        ),
      ).toBe('23514');
      expect(
        await sqlState(
          cl,
          "INSERT INTO posting_reports (user_id, job_id, reason, note) VALUES ($1, $2, 'scam', $3)",
          [a, j, 'x'.repeat(501)],
        ),
      ).toBe('23514');
    });
  });

  it('lets the app role read the flags but never write them', async () => {
    const j = await job('Flags');
    await report(a, j);
    await asRole(tdb.pool, 'autopilot_app', b, async (cl) => {
      const seen = await cl.query<{ report_count: number }>(
        'SELECT report_count FROM posting_report_flags WHERE job_id = $1',
        [j],
      );
      expect(seen.rows[0]?.report_count).toBe(1);
      expect(
        await sqlState(cl, 'UPDATE posting_report_flags SET report_count = 9 WHERE job_id = $1', [
          j,
        ]),
      ).toBe('42501');
      expect(
        await sqlState(
          cl,
          'INSERT INTO posting_report_flags (job_id, report_count) VALUES ($1, 3)',
          [randomUUID()],
        ),
      ).toBe('42501');
    });
  });

  it('cannot delete a report, so one user cannot report again and again to flag a posting', async () => {
    const j = await job('Cycle');
    await report(a, j);
    await asRole(tdb.pool, 'autopilot_app', a, async (cl) => {
      expect(
        await sqlState(cl, 'DELETE FROM posting_reports WHERE user_id = $1 AND job_id = $2', [
          a,
          j,
        ]),
      ).toBe('42501');
    });
    // The attempted undo changed nothing, and a repeat report stays a no-op.
    for (let i = 0; i < 4; i++) expect(await report(a, j)).toBe(false);
    const row = await q<{ report_count: number; flagged_at: Date | null }>(
      'SELECT report_count, flagged_at FROM posting_report_flags WHERE job_id = $1',
      [j],
    );
    expect(row[0]?.report_count).toBe(1);
    expect(row[0]?.flagged_at).toBeNull();
  });

  it('removes a deleted user reports through the cascade', async () => {
    const gone = randomUUID();
    await tdb.pool.query('INSERT INTO users (id, workos_user_id, email) VALUES ($1, $2, $3)', [
      gone,
      'wos_report_gone',
      'gone@example.test',
    ]);
    const j = await job('Cascade');
    await report(gone, j);
    await tdb.pool.query('DELETE FROM users WHERE id = $1', [gone]);
    expect(await q('SELECT 1 FROM posting_reports WHERE job_id = $1', [j])).toHaveLength(0);
  });
});
