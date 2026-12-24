/**
 * CO-16 part 2 (TM-DSC-02), real Postgres: the automatic scam flag is its own state beside the user
 * reports (their counts never move), is written only through two scope-gated definer functions,
 * hides a posting from the feed while it stands, is undone by a reviewer's clear (which holds for
 * the same content but not for an edit), and is taken back when an edited posting scores clean.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  applyAutoFlag,
  listScamCandidates,
  markScamScored,
  type AutoFlagSignal,
} from './posting-auto-flag.js';
import { reportPosting } from './posting-reports.js';
import { loadQueueCandidates } from './queue.js';
import {
  asRole,
  createTestDatabase,
  DATABASE_URL,
  loginDataAccess,
  sqlState,
  TEST_TERMS_FLAGS,
  type TestDatabase,
} from './__tests__/db.js';

import { testTraceOrigin } from '@autopilot/contracts/testing';
describe.skipIf(DATABASE_URL === undefined)('CO-16 automatic posting flag', () => {
  let tdb: TestDatabase;
  const user = randomUUID();
  const other = randomUUID();
  let profile = '';
  let data: Awaited<ReturnType<typeof loginDataAccess>>;
  const q = async <T extends Record<string, unknown>>(text: string, values: unknown[] = []) =>
    (await tdb.pool.query<T>(text, values)).rows;
  const discovery = <T>(fn: Parameters<typeof data.withSystemTx<T>>[1]) =>
    data.withSystemTx({ scope: 'discovery', reason: 'test', trace: testTraceOrigin() }, fn);
  /** Only the table owner may run the clear (no role is granted it yet); the test plays that owner. */
  const clearAsOwner = async (jobId: string): Promise<boolean> => {
    const c = await tdb.pool.connect();
    try {
      await c.query('BEGIN');
      await c.query("SELECT set_config('app.system_scope', 'posting_review', true)");
      const r = await c.query('SELECT app_posting_auto_clear($1) AS r', [jobId]);
      await c.query('COMMIT');
      return (r.rows[0] as { r: boolean }).r;
    } finally {
      c.release();
    }
  };
  const flag = (jobId: string, hash: string, signals: readonly AutoFlagSignal[]) =>
    discovery((tx) => applyAutoFlag(tx, jobId, hash, signals));
  const row = async (jobId: string) =>
    (
      await q<{
        report_count: number;
        established_count: number;
        flagged_at: Date | null;
        auto_signals: string[] | null;
        auto_flagged_at: Date | null;
        auto_cleared_at: Date | null;
        auto_content_hash: string | null;
      }>('SELECT * FROM posting_report_flags WHERE job_id = $1', [jobId])
    )[0];
  const queueFor = async (): Promise<string[]> =>
    (await data.withUserTx(user, (tx) => loadQueueCandidates(tx, user, profile, new Date()))).map(
      (r) => r.jobId,
    );

  async function job(title: string, hash = 'h1'): Promise<string> {
    const rows = await q<{ id: string }>(
      `INSERT INTO jobs (title, terms_flags, content_hash, description_text, first_seen_at)
       VALUES ($1, $2, $3, 'text', now()) RETURNING id`,
      [title, JSON.stringify(TEST_TERMS_FLAGS), hash],
    );
    return rows[0]?.id as string;
  }
  async function match(jobId: string, userId = user): Promise<void> {
    await q(
      `INSERT INTO matches (user_id, profile_id, job_id, score, status, policy_version)
       VALUES ($1, $2, $3, 80, 'scored', 'p1')`,
      [userId, profile, jobId],
    );
  }

  beforeAll(async () => {
    tdb = await createTestDatabase();
    data = await loginDataAccess(tdb, 'worker', { max: 4 });
    for (const [i, id] of [user, other].entries()) {
      await tdb.pool.query('INSERT INTO users (id, workos_user_id, email) VALUES ($1, $2, $3)', [
        id,
        `wos_autoflag_${String(i)}`,
        `autoflag${String(i)}@example.test`,
      ]);
    }
    const p = await q<{ id: string }>(
      "INSERT INTO profiles (user_id, name) VALUES ($1, 'P') RETURNING id",
      [user],
    );
    profile = p[0]?.id as string;
  });
  afterAll(async () => {
    await data.close();
    await tdb.drop();
  });

  it('flags with signal codes, leaves the user report counts alone and hides the job from the queue', async () => {
    const j = await job('Scam one');
    await match(j);
    expect(await queueFor()).toContain(j);
    expect(await flag(j, 'h1', ['payment_request'])).toBe('flagged');
    const r = await row(j);
    expect(r).toMatchObject({
      report_count: 0,
      established_count: 0,
      flagged_at: null,
      auto_signals: ['payment_request'],
      auto_content_hash: 'h1',
      auto_cleared_at: null,
    });
    expect(r?.auto_flagged_at).not.toBeNull();
    expect(await queueFor()).not.toContain(j);
  });

  it('is idempotent for the same content', async () => {
    const j = await job('Scam two');
    await flag(j, 'h1', ['off_platform_contact', 'free_mail_contact']);
    const first = (await row(j))?.auto_flagged_at;
    expect(await flag(j, 'h1', ['off_platform_contact', 'free_mail_contact'])).toBe('unchanged');
    expect((await row(j))?.auto_flagged_at).toEqual(first);
  });

  it('keeps user reports and the automatic flag side by side', async () => {
    const j = await job('Both');
    await match(j);
    await data.withUserTx(user, (tx) =>
      reportPosting(tx, { userId: user, jobId: j, reason: 'scam', note: null }),
    );
    await flag(j, 'h1', ['payment_request']);
    expect(await row(j)).toMatchObject({ report_count: 1, auto_content_hash: 'h1' });
    // A later user report still counts on the same row, without touching the auto columns.
    await data
      .withUserTx(other, (tx) =>
        reportPosting(tx, { userId: other, jobId: j, reason: 'scam', note: null }),
      )
      .catch(() => undefined);
    expect((await row(j))?.auto_signals).toEqual(['payment_request']);
  });

  it('a reviewer clear shows the job again, holds for the same content and not for an edit', async () => {
    const j = await job('Cleared');
    await match(j);
    await flag(j, 'h1', ['payment_request']);
    expect(await queueFor()).not.toContain(j);

    expect(await clearAsOwner(j)).toBe(true);
    expect(await clearAsOwner(j)).toBe(false);
    expect((await row(j))?.auto_cleared_at).not.toBeNull();
    expect(await queueFor()).toContain(j);

    // Scored again on the same content: never flagged again.
    expect(await flag(j, 'h1', ['payment_request'])).toBe('cleared');
    expect(await queueFor()).toContain(j);

    // An edit changes the content hash: scored on its own merits, flagged again and un-cleared.
    expect(await flag(j, 'h2', ['payment_request'])).toBe('flagged');
    expect(await row(j)).toMatchObject({ auto_content_hash: 'h2', auto_cleared_at: null });
    expect(await queueFor()).not.toContain(j);
  });

  it('takes a flag back when an edited posting scores clean', async () => {
    const j = await job('Edited clean');
    await match(j);
    await flag(j, 'h1', ['payment_request']);
    expect(await flag(j, 'h2', [])).toBe('retracted');
    expect(await row(j)).toBeUndefined();
    expect(await queueFor()).toContain(j);
    expect(await flag(j, 'h2', [])).toBe('none');
  });

  it('keeps the user report counts when it takes an automatic flag back', async () => {
    const j = await job('Reported and edited');
    await data.withUserTx(user, (tx) =>
      reportPosting(tx, { userId: user, jobId: j, reason: 'scam', note: null }),
    );
    await flag(j, 'h1', ['pay_above_band', 'apply_host_mismatch']);
    expect(await flag(j, 'h2', [])).toBe('retracted');
    expect(await row(j)).toMatchObject({
      report_count: 1,
      auto_signals: null,
      auto_flagged_at: null,
      auto_content_hash: null,
    });
  });

  it('answers only system scope discovery (flag) and posting_review (clear), with no user', async () => {
    const j = await job('Scopes');
    const FLAG = "SELECT app_posting_auto_flag($1, 'h1', ARRAY['payment_request'])";
    const CLEAR = 'SELECT app_posting_auto_clear($1)';
    await asRole(tdb.pool, 'autopilot_app', user, async (c) => {
      expect(await sqlState(c, FLAG, [j])).toBe('42501');
      expect(await sqlState(c, CLEAR, [j])).toBe('42501');
    });
    for (const [scope, call, userId] of [
      ['posting_review', FLAG, null],
      ['discovery', CLEAR, null],
      ['posting_review', CLEAR, null],
      ['discovery', FLAG, user],
      ['matching', FLAG, user],
    ] as const) {
      await asRole(tdb.pool, 'autopilot_worker', userId, async (c) => {
        await c.query("SELECT set_config('app.system_scope', $1, true)", [scope]);
        expect(await sqlState(c, call, [j]), `${scope} ${call}`).toBe('42501');
      });
    }
    expect(await row(j)).toBeUndefined();
  });

  it('rejects bad arguments, and the worker role cannot write the table itself', async () => {
    const j = await job('Bad args');
    await asRole(tdb.pool, 'autopilot_worker', null, async (c) => {
      await c.query("SELECT set_config('app.system_scope', 'discovery', true)");
      expect(
        await sqlState(c, "SELECT app_posting_auto_flag($1, '', ARRAY['payment_request'])", [j]),
      ).toBe('23514');
      expect(
        await sqlState(c, "SELECT app_posting_auto_flag($1, 'h', ARRAY['not_a_signal'])", [j]),
      ).toBe('23514');
      expect(
        await sqlState(
          c,
          "SELECT app_posting_auto_flag($1, 'h', ARRAY['payment_request','off_platform_contact','apply_host_mismatch','pay_above_band','free_mail_contact','payment_request'])",
          [j],
        ),
      ).toBe('23514');
      expect(
        await sqlState(
          c,
          "INSERT INTO posting_report_flags (job_id, report_count, auto_signals, auto_flagged_at, auto_content_hash) VALUES ($1, 0, ARRAY['payment_request'], now(), 'h')",
          [j],
        ),
      ).toBe('42501');
    });
  });

  it('the table rejects an inconsistent auto state', async () => {
    const j = await job('Inconsistent');
    const c = await tdb.pool.connect();
    try {
      await c.query('BEGIN');
      expect(
        await sqlState(
          c,
          "INSERT INTO posting_report_flags (job_id, report_count, auto_signals) VALUES ($1, 1, ARRAY['payment_request'])",
          [j],
        ),
      ).toBe('23514');
      expect(
        await sqlState(
          c,
          'INSERT INTO posting_report_flags (job_id, report_count) VALUES ($1, 0)',
          [j],
        ),
      ).toBe('23514');
    } finally {
      await c.query('ROLLBACK');
      c.release();
    }
  });

  it('lists open postings whose current content is not scored, and marks them scored', async () => {
    const j = await job('To score', 'hx');
    const ids = async () => (await discovery((tx) => listScamCandidates(tx, 500))).map((c) => c.id);
    expect(await ids()).toContain(j);
    await discovery((tx) => markScamScored(tx, j, 'stale-hash'));
    expect(await ids()).toContain(j);
    await discovery((tx) => markScamScored(tx, j, 'hx'));
    expect(await ids()).not.toContain(j);
    await q("UPDATE jobs SET content_hash = 'hy' WHERE id = $1", [j]);
    expect(await ids()).toContain(j);
    await q('UPDATE jobs SET closed_at = now() WHERE id = $1', [j]);
    expect(await ids()).not.toContain(j);
  });
});
