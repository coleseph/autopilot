/**
 * CO-16 follow-up, real Postgres: a staff member clears an automatic scam flag on a posting through
 * support_clear_posting_flag, the only way anyone can run app_posting_auto_clear. It needs an active
 * staff identity, a ticket reference and a closed-vocabulary reason; it audits the clear (actor
 * support:<staff>, no user), is serialised per staff member by an advisory lock, is limited to 20 clears
 * an hour per staff member, and only autopilot_support may execute it.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDatabase } from './client.js';
import { applyAutoFlag } from './posting-auto-flag.js';
import { withSupportTx } from './support.js';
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
const pgCode = (err: unknown) => (err as { cause?: { code?: string } }).cause?.code;

describe.skipIf(DATABASE_URL === undefined)('CO-16 support clears a posting flag', () => {
  let tdb: TestDatabase;
  let worker: Awaited<ReturnType<typeof loginDataAccess>>;
  const staff = randomUUID();
  const admin = randomUUID();
  const disabled = randomUUID();
  const q = async <T extends Record<string, unknown>>(text: string, values: unknown[] = []) =>
    (await tdb.pool.query<T>(text, values)).rows;
  const db = () => createDatabase(tdb.pool);

  /** A posting with a standing automatic flag. */
  async function flagged(title: string): Promise<string> {
    const rows = await q<{ id: string }>(
      `INSERT INTO jobs (title, terms_flags, content_hash, description_text, first_seen_at)
       VALUES ($1, $2, 'h1', 'text', now()) RETURNING id`,
      [title, JSON.stringify(TEST_TERMS_FLAGS)],
    );
    const id = rows[0]?.id as string;
    await worker.withSystemTx(
      { scope: 'discovery', reason: 'test', trace: testTraceOrigin() },
      (tx) => applyAutoFlag(tx, id, 'h1', ['payment_request']),
    );
    return id;
  }
  const clear = (job: string, ticket = 'SUP-1', reason = 'not_scam', who = staff) =>
    withSupportTx(db(), { staffId: who, traceId: testTraceOrigin().traceId }, (tx) =>
      tx.clearPostingFlag(job, ticket, reason),
    );
  const row = async (job: string) =>
    (
      await q<{
        auto_cleared_at: Date | null;
        auto_cleared_by: string | null;
        auto_cleared_ref: string | null;
        auto_cleared_reason: string | null;
      }>(
        `SELECT auto_cleared_at, auto_cleared_by, auto_cleared_ref, auto_cleared_reason
           FROM posting_report_flags WHERE job_id = $1`,
        [job],
      )
    )[0];

  beforeAll(async () => {
    tdb = await createTestDatabase();
    worker = await loginDataAccess(tdb, 'worker', { max: 4 });
    await q(
      `INSERT INTO staff_users (id, auth_subject, email, role, disabled_at) VALUES
         ($1, 'pc-1', 'agent@corp.test', 'support', NULL),
         ($2, 'pc-2', 'admin@corp.test', 'admin', NULL),
         ($3, 'pc-3', 'gone@corp.test', 'support', now())`,
      [staff, admin, disabled],
    );
  });
  afterAll(async () => {
    await worker.close();
    await tdb.drop();
  });

  it('refuses an unknown or disabled staff member and changes nothing', async () => {
    const j = await flagged('No identity');
    for (const who of [randomUUID(), disabled])
      await expect(clear(j, 'SUP-1', 'not_scam', who)).rejects.toSatisfy(
        (e) => pgCode(e) === '42501',
      );
    await asRole(tdb.pool, 'autopilot_support', null, async (c) => {
      expect(
        await sqlState(c, "SELECT support_clear_posting_flag($1, 'SUP-1', 'not_scam')", [j]),
      ).toBe('42501');
    });
    expect((await row(j))?.auto_cleared_at).toBeNull();
  });

  it('needs a ticket reference and a reason from the closed list', async () => {
    const j = await flagged('Bad arguments');
    for (const ticket of ['', 'not a ticket!', 'x'.repeat(41)])
      await expect(clear(j, ticket)).rejects.toSatisfy((e) => pgCode(e) === '23514');
    for (const reason of ['', 'because I said so', 'NOT_SCAM'])
      await expect(clear(j, 'SUP-1', reason)).rejects.toSatisfy((e) => pgCode(e) === '23514');
    expect((await row(j))?.auto_cleared_at).toBeNull();
  });

  it('clears a standing flag, records who, why and the ticket, and writes a user-less audit row', async () => {
    const j = await flagged('Clear me');
    await expect(clear(j, 'SUP-2', 'legitimate_employer')).resolves.toBe(true);
    expect(await row(j)).toMatchObject({
      auto_cleared_by: staff,
      auto_cleared_ref: 'SUP-2',
      auto_cleared_reason: 'legitimate_employer',
    });
    expect((await row(j))?.auto_cleared_at).not.toBeNull();
    const audit = await q<{
      user_id: string | null;
      actor: string;
      target_type: string;
      reason: string | null;
    }>(
      "SELECT user_id, actor, target_type, reason FROM audit_events WHERE action = 'support.posting_flag_clear' AND target_id = $1",
      [j],
    );
    expect(audit).toEqual([
      {
        user_id: null,
        actor: `support:${staff}`,
        target_type: 'job',
        reason: 'legitimate_employer;ticket=SUP-2',
      },
    ]);
    // Nothing standing any more: false, and no second audit row.
    await expect(clear(j, 'SUP-3')).resolves.toBe(false);
    await expect(clear(randomUUID(), 'SUP-3')).resolves.toBe(false);
    expect(
      await q(
        "SELECT 1 FROM audit_events WHERE action = 'support.posting_flag_clear' AND target_id = $1",
        [j],
      ),
    ).toHaveLength(1);
  });

  it('lets an admin clear too, and an edited posting is flagged again afterwards', async () => {
    const j = await flagged('Admin clear');
    await expect(clear(j, 'SUP-4', 'false_signal', admin)).resolves.toBe(true);
    await worker.withSystemTx(
      { scope: 'discovery', reason: 'test', trace: testTraceOrigin() },
      (tx) => applyAutoFlag(tx, j, 'h2', ['off_platform_contact']),
    );
    expect((await row(j))?.auto_cleared_at).toBeNull();
  });

  it('is executable by autopilot_support only, and app_posting_auto_clear still by nobody', async () => {
    const j = await flagged('Grants');
    const CALL = "SELECT support_clear_posting_flag($1, 'SUP-5', 'not_scam')";
    for (const role of [
      'autopilot_app',
      'autopilot_worker',
      'autopilot_analytics',
      'autopilot_breakglass',
    ] as const)
      await asRole(tdb.pool, role, null, async (c) => {
        expect(await sqlState(c, CALL, [j]), role).toBe('42501');
      });
    await asRole(tdb.pool, 'autopilot_support', null, async (c) => {
      await c.query("SELECT set_config('app.system_scope', 'posting_review', true)");
      expect(await sqlState(c, 'SELECT app_posting_auto_clear($1)', [j])).toBe('42501');
    });
    expect((await row(j))?.auto_cleared_at).toBeNull();
  });

  it('limits one staff member to 20 clears an hour, even in parallel, without limiting another', async () => {
    const busy = randomUUID();
    await q(
      "INSERT INTO staff_users (id, auth_subject, email, role) VALUES ($1, 'pc-busy', 'busy@corp.test', 'support')",
      [busy],
    );
    const jobs: string[] = [];
    for (let i = 0; i < 21; i++) jobs.push(await flagged(`Limit ${String(i)}`));
    const results = await Promise.allSettled(jobs.map((j) => clear(j, 'SUP-RL', 'not_scam', busy)));
    const ok = results.filter((r) => r.status === 'fulfilled' && r.value);
    const refused = results.filter((r) => r.status === 'rejected' && pgCode(r.reason) === '42501');
    expect(ok).toHaveLength(20);
    expect(refused).toHaveLength(1);
    const left = jobs[jobs.findIndex((_, i) => results[i]?.status === 'rejected')] as string;
    expect((await row(left))?.auto_cleared_at).toBeNull();
    await expect(clear(left, 'SUP-RL', 'not_scam', staff)).resolves.toBe(true);
  });

  it('the user-less audit policy needs its own gate: the migrator cannot insert the row without it (CO-16 follow-up)', async () => {
    const insert = `INSERT INTO audit_events (user_id, actor, action, target_type, target_id, reason)
      VALUES (NULL, 'support:${staff}', 'support.posting_flag_clear', 'job', 'x', 'r')`;
    const attempt = async (open: boolean): Promise<string | null> => {
      const c = await tdb.pool.connect();
      try {
        await c.query('BEGIN');
        await c.query('SET LOCAL ROLE autopilot_migrator');
        if (open) await c.query("SELECT set_config('app.posting_clear', 'on', true)");
        await c.query(insert);
        return null;
      } catch (e) {
        return (e as Error).message;
      } finally {
        await c.query('ROLLBACK');
        c.release();
      }
    };
    expect(await attempt(false)).toContain('row-level security'); // the policy refuses it
    expect(await attempt(true)).toBeNull(); // only a function that opens the gate can write it
  });
});
