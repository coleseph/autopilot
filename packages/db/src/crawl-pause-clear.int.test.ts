/**
 * T-950 part 4, real Postgres: an administrator lifts a crawl pause through support_crawl_pause_clear.
 * It needs an active admin (support staff cannot), a ticket reference, and is limited to 20 clears an
 * hour per staff member. It records a resume event on the board, drops the host's refusal hold, and
 * audits `crawl.pause_cleared` with the staff id, no user and the ticket. Only autopilot_support may
 * execute it.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDatabase } from './client.js';
import { withSupportTx } from './support.js';
import { asRole, createTestDatabase, DATABASE_URL, type TestDatabase } from './__tests__/db.js';
import { testTraceOrigin } from '@autopilot/contracts/testing';

const pgCode = (err: unknown) => (err as { cause?: { code?: string } }).cause?.code;

describe.skipIf(DATABASE_URL === undefined)('T-950 support lifts a crawl pause', () => {
  let tdb: TestDatabase;
  const admin = randomUUID();
  const support = randomUUID();
  const gone = randomUUID();
  const q = async <T extends Record<string, unknown>>(text: string, values: unknown[] = []) =>
    (await tdb.pool.query<T>(text, values)).rows;
  const db = () => createDatabase(tdb.pool);
  const trace = testTraceOrigin().traceId;
  const as = <T>(who: string, fn: Parameters<typeof withSupportTx<T>>[2]) =>
    withSupportTx(db(), { staffId: who, traceId: trace }, fn);

  async function paused(slug: string, reason = 'bot_check'): Promise<string> {
    const r = await q<{ id: string }>(
      `INSERT INTO company_boards (ats, slug, paused_until, paused_reason, pause_count)
       VALUES ('greenhouse', $1, now() + interval '7 days', $2, 2) RETURNING id`,
      [slug, reason],
    );
    return r[0]?.id ?? '';
  }

  beforeAll(async () => {
    tdb = await createTestDatabase();
    await q(
      `INSERT INTO staff_users (id, auth_subject, email, role, disabled_at) VALUES
         ($1, 'cp-1', 'admin@corp.test', 'admin', NULL),
         ($2, 'cp-2', 'agent@corp.test', 'support', NULL),
         ($3, 'cp-3', 'gone@corp.test', 'admin', now())`,
      [admin, support, gone],
    );
  });
  afterAll(async () => {
    await tdb.drop();
  });

  it('T-950 lifts the pause, records the resume and audits the clear', async () => {
    const id = await paused('lift-a');
    await q(
      `INSERT INTO crawl_host_holds (host_key, until, reason, set_by)
       VALUES ('boards-api.greenhouse.io', now() + interval '1 day', 'bot_check', 'test')`,
    );
    expect(await as(admin, (tx) => tx.clearCrawlPause(id, 'SUP-42'))).toBe(true);
    const board = (
      await q<{ paused_until: Date | null; paused_reason: string | null; pause_count: number }>(
        'SELECT paused_until, paused_reason, pause_count FROM company_boards WHERE id = $1',
        [id],
      )
    )[0];
    expect(board).toEqual({ paused_until: null, paused_reason: null, pause_count: 0 });
    const events = await q<{ kind: string; reason: string; pause_count: number; trace_id: string }>(
      'SELECT kind, reason, pause_count, trace_id FROM crawl_board_events WHERE board_id = $1',
      [id],
    );
    expect(events).toEqual([
      {
        kind: 'resumed',
        reason: 'bot_check',
        pause_count: 2,
        trace_id: trace,
      },
    ]);
    expect(await q('SELECT 1 FROM crawl_host_holds')).toEqual([]);
    const audit = await q<{
      user_id: string | null;
      actor: string;
      reason: string;
      target_id: string;
    }>(
      `SELECT user_id, actor, reason, target_id FROM audit_events WHERE action = 'crawl.pause_cleared'`,
    );
    expect(audit).toEqual([
      {
        user_id: null,
        actor: `support:${admin}`,
        reason: 'bot_check;ticket=SUP-42',
        target_id: id,
      },
    ]);
    // A board that is no longer paused reports false and writes nothing more.
    expect(await as(admin, (tx) => tx.clearCrawlPause(id, 'SUP-42'))).toBe(false);
    expect(await q('SELECT 1 FROM crawl_board_events WHERE board_id = $1', [id])).toHaveLength(1);
  });

  it('T-950 lists the paused boards for an admin and for no one else', async () => {
    const id = await paused('list-a', 'robots_disallowed');
    const rows = await as(admin, (tx) => tx.listPausedCrawlBoards(50));
    expect(rows.find((r) => r.boardId === id)).toMatchObject({
      ats: 'greenhouse',
      slug: 'list-a',
      reason: 'robots_disallowed',
      pauseCount: 2,
    });
    for (const who of [support, gone, randomUUID()])
      await expect(as(who, (tx) => tx.listPausedCrawlBoards(5))).rejects.toSatisfy(
        (e) => pgCode(e) === '42501',
      );
  });

  it('T-950 refuses support staff, a disabled admin, an unknown id and a bad ticket', async () => {
    const id = await paused('refuse-a');
    for (const who of [support, gone, randomUUID()])
      await expect(as(who, (tx) => tx.clearCrawlPause(id, 'SUP-1'))).rejects.toSatisfy(
        (e) => pgCode(e) === '42501',
      );
    for (const ticket of ['', 'no!', 'x'.repeat(41)])
      await expect(as(admin, (tx) => tx.clearCrawlPause(id, ticket))).rejects.toSatisfy(
        (e) => pgCode(e) === '23514',
      );
    const still = await q(
      'SELECT 1 FROM company_boards WHERE id = $1 AND paused_until IS NOT NULL',
      [id],
    );
    expect(still).toHaveLength(1);
  });

  it('T-950 limits one staff member to 20 clears an hour', async () => {
    await q(`DELETE FROM audit_events WHERE action = 'crawl.pause_cleared' AND actor = $1`, [
      `support:${admin}`,
    ]).catch(() => undefined);
    const ids: string[] = [];
    for (let i = 0; i < 21; i += 1) ids.push(await paused(`limit-${String(i)}`));
    const clears = await q<{ n: string }>(
      "SELECT count(*)::text AS n FROM audit_events WHERE action = 'crawl.pause_cleared'",
    );
    const used = Number(clears[0]?.n ?? 0);
    for (const id of ids.slice(0, 20 - used))
      expect(await as(admin, (tx) => tx.clearCrawlPause(id, 'SUP-2'))).toBe(true);
    await expect(
      as(admin, (tx) => tx.clearCrawlPause(ids[20 - used] ?? '', 'SUP-2')),
    ).rejects.toSatisfy((e) => pgCode(e) === '42501');
  });

  it('T-950 lets only autopilot_support execute the functions', async () => {
    const id = await paused('exec-a');
    for (const role of ['autopilot_worker', 'autopilot_app'] as const)
      await expect(
        asRole(tdb.pool, role, null, (c) =>
          c.query('SELECT support_crawl_pause_clear($1::uuid, $2)', [id, 'SUP-3']),
        ),
      ).rejects.toThrow(/permission denied/u);
  });
});
