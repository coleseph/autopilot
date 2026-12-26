/**
 * T-950 §D4 and §D5 on real Postgres 16: a bot check or a robots.txt refusal pauses a board until a
 * review, a host hold keeps claims off a blocked host, and every pause and resume leaves an event.
 * The pause writes through the board's lease, so a lost lease records neither the pause nor the event.
 */
import { randomUUID } from 'node:crypto';
import { testTraceOrigin } from '@autopilot/contracts/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  claimLeasedBoards,
  LeaseLost,
  recordLeasedBoardCheck,
  releaseBoardLease,
  withBoardLease,
  type BoardLease,
} from './crawl-lease.js';
import { holdHost } from './discovery.js';
import { claimBoardsForHealthProbe, recordHealthProbe } from './registry.js';
import type { Tx } from './tx.js';
import {
  createTestDatabase,
  DATABASE_URL,
  loginDataAccess,
  type TestDatabase,
} from './__tests__/db.js';

const T0 = new Date('2027-01-05T10:00:00.000Z');
const days = (n: number): Date => new Date(T0.getTime() + n * 86_400_000);
const TRACE = 'a'.repeat(32);

describe.skipIf(DATABASE_URL === undefined)('T-950 board pauses (real Postgres)', () => {
  let tdb: TestDatabase;
  let data: Awaited<ReturnType<typeof loginDataAccess>>;
  let boardId = '';
  const request = (reason: string) => ({ reason, trace: testTraceOrigin() });
  const sys = <T>(fn: (tx: Tx) => Promise<T>): Promise<T> =>
    data.withSystemTx({ scope: 'discovery', ...request('test') }, fn);

  beforeAll(async () => {
    tdb = await createTestDatabase();
    data = await loginDataAccess(tdb, 'worker', { max: 4 });
  });
  afterAll(async () => {
    await data.close();
    await tdb.drop();
  });
  beforeEach(async () => {
    // The event log is append-only, so boards that have events cannot be deleted: retire them.
    await tdb.pool.query('UPDATE company_boards SET retired_at = now()');
    await tdb.pool.query('DELETE FROM crawl_host_holds');
    boardId = (
      await tdb.pool.query<{ id: string }>(
        `INSERT INTO company_boards (ats, slug, url)
         VALUES ('careers', $1, 'https://careers.acme.test/jobs') RETURNING id`,
        [`acme-${randomUUID()}`],
      )
    ).rows[0]?.id as string;
  });

  const claim = async (worker: string, now: Date): Promise<BoardLease | null> => {
    const got = await sys((tx) =>
      claimLeasedBoards(tx, { worker, limit: 5, leaseSeconds: 120, now }),
    );
    return got[0]?.lease ?? null;
  };
  const record = (
    lease: BoardLease,
    check: Parameters<typeof recordLeasedBoardCheck>[2],
    now: Date,
  ) =>
    withBoardLease(data, lease, request('record'), (tx) =>
      recordLeasedBoardCheck(tx, lease, check, now, TRACE),
    );
  const row = async () =>
    (
      await tdb.pool.query<{
        paused_until: Date | null;
        paused_reason: string | null;
        pause_count: number;
        due_at: Date | null;
        failure_count: number;
        leased_by: string | null;
      }>(
        `SELECT paused_until, paused_reason, pause_count, due_at, failure_count, leased_by
           FROM company_boards WHERE id = $1`,
        [boardId],
      )
    ).rows[0];
  const events = async () =>
    (
      await tdb.pool.query<{
        kind: string;
        reason: string | null;
        pause_count: number;
        lease_seq: string | null;
        trace_id: string | null;
      }>(
        `SELECT kind, reason, pause_count, lease_seq::text, trace_id
           FROM crawl_board_events WHERE board_id = $1 ORDER BY created_at, id`,
        [boardId],
      )
    ).rows;
  const pause = { status: 'paused', reason: 'bot_check', hostWide: false } as const;
  const clean = { status: 'not_modified' } as const;

  it('T-950 AC 4 pauses a board for 7 days, then 14, 28 and at most 30, and never claims it before', async () => {
    let now = T0;
    const lengths: number[] = [];
    for (let i = 0; i < 4; i += 1) {
      const lease = await claim(`w${String(i)}`, now);
      expect(lease, `pass ${String(i)} claims the board at its review`).not.toBeNull();
      await record(lease as BoardLease, pause, now);
      const r = await row();
      expect(r?.pause_count).toBe(i + 1);
      expect(r?.paused_reason).toBe('bot_check');
      expect(r?.due_at?.getTime()).toBe(r?.paused_until?.getTime());
      lengths.push(((r?.paused_until as Date).getTime() - now.getTime()) / 86_400_000);
      // Not claimable at any time before the pause ends, however often a lane asks.
      for (const d of [0, 1, 3, (lengths[i] ?? 0) - 0.01]) {
        expect(await claim('other', new Date(now.getTime() + d * 86_400_000))).toBeNull();
      }
      now = r?.paused_until as Date;
    }
    expect(lengths).toEqual([7, 14, 28, 30]);
    // Failures are untouched: a pause is not a failing board.
    expect((await row())?.failure_count).toBe(0);
  });

  it('T-950 AC 4 claims a paused board once at the review, and a clean answer resumes it', async () => {
    const first = (await claim('w1', T0)) as BoardLease;
    await record(first, pause, T0);
    const end = (await row())?.paused_until as Date;
    expect(end.getTime() - T0.getTime()).toBe(7 * 86_400_000);
    const review = await sys((tx) =>
      claimLeasedBoards(tx, { worker: 'w2', limit: 5, leaseSeconds: 120, now: end }),
    );
    expect(review).toHaveLength(1);
    expect(review[0]?.reviewing).toBe(true);
    // While the review runs nobody else takes it.
    expect(await claim('w3', end)).toBeNull();
    await record(review[0]?.lease as BoardLease, clean, end);
    const r = await row();
    expect([r?.paused_until, r?.paused_reason, r?.pause_count]).toEqual([null, null, 0]);
    expect((await events()).map((e) => [e.kind, e.reason, e.pause_count])).toEqual([
      ['paused', 'bot_check', 1],
      ['resumed', 'bot_check', 1],
    ]);
  });

  it('T-950 AC 4 doubles the pause when the review is refused again', async () => {
    const first = (await claim('w1', T0)) as BoardLease;
    await record(first, { status: 'paused', reason: 'robots_disallowed', hostWide: false }, T0);
    const end = (await row())?.paused_until as Date;
    const review = (await claim('w2', end)) as BoardLease;
    await record(review, { status: 'paused', reason: 'robots_disallowed', hostWide: false }, end);
    const r = await row();
    expect(r?.pause_count).toBe(2);
    expect(((r?.paused_until as Date).getTime() - end.getTime()) / 86_400_000).toBe(14);
    expect((await events()).map((e) => [e.kind, e.reason, e.pause_count])).toEqual([
      ['paused', 'robots_disallowed', 1],
      ['paused', 'robots_disallowed', 2],
    ]);
  });

  it('T-950 AC 4 keeps the pause through an ordinary failure at the review', async () => {
    const first = (await claim('w1', T0)) as BoardLease;
    await record(first, pause, T0);
    const end = (await row())?.paused_until as Date;
    await record((await claim('w2', end)) as BoardLease, { status: 'failed' }, end);
    const r = await row();
    expect(r?.pause_count).toBe(1);
    expect(r?.paused_reason).toBe('bot_check');
    expect(r?.failure_count).toBe(1);
    expect(await events()).toHaveLength(1);
  });

  it('T-950 AC 4 writes each event with the lease number and trace id of the write', async () => {
    const lease = (await claim('w1', T0)) as BoardLease;
    await record(lease, pause, T0);
    expect(await events()).toEqual([
      { kind: 'paused', reason: 'bot_check', pause_count: 1, lease_seq: '1', trace_id: TRACE },
    ]);
  });

  it('T-950 AC 4 records nothing when the lease was lost: no pause, no event, no hold', async () => {
    const stale = (await claim('w1', T0)) as BoardLease;
    // Expire the lease, then another worker takes the board (seq 2).
    const later = new Date(T0.getTime() + 10 * 60_000);
    const taken = (await claim('w2', later)) as BoardLease;
    expect(taken.seq).toBe(stale.seq + 1);
    await expect(
      record(stale, { status: 'paused', reason: 'bot_check', hostWide: true }, later),
    ).rejects.toBeInstanceOf(LeaseLost);
    const r = await row();
    expect([r?.paused_until, r?.pause_count, r?.leased_by]).toEqual([null, 0, 'w2']);
    expect(await events()).toEqual([]);
    expect((await tdb.pool.query('SELECT 1 FROM crawl_host_holds')).rowCount).toBe(0);
  });

  it('T-950 AC 4 holds the host of a host-wide pause until the pause ends, and claims skip it', async () => {
    const second = (
      await tdb.pool.query<{ id: string }>(
        `INSERT INTO company_boards (ats, slug, url)
         VALUES ('careers', $1, 'https://careers.acme.test/other') RETURNING id`,
        [`other-${randomUUID()}`],
      )
    ).rows[0]?.id as string;
    const elsewhere = (
      await tdb.pool.query<{ id: string }>(
        `INSERT INTO company_boards (ats, slug, url)
         VALUES ('careers', $1, 'https://careers.beta.test/jobs') RETURNING id`,
        [`beta-${randomUUID()}`],
      )
    ).rows[0]?.id as string;
    const all = await sys((tx) =>
      claimLeasedBoards(tx, { worker: 'w1', limit: 10, leaseSeconds: 120, now: T0 }),
    );
    expect(all).toHaveLength(3);
    const lease = all.find((b) => b.id === boardId)?.lease as BoardLease;
    await record(lease, { status: 'paused', reason: 'bot_check', hostWide: true }, T0);
    const hold = (
      await tdb.pool.query<{ host_key: string; until: Date; reason: string; set_by: string }>(
        'SELECT host_key, until, reason, set_by FROM crawl_host_holds',
      )
    ).rows;
    expect(hold).toEqual([
      {
        host_key: 'careers.acme.test',
        until: (await row())?.paused_until,
        reason: 'bot_check',
        set_by: 'w1',
      },
    ]);
    // The other boards give their leases back; the one on the held host is not claimed again.
    for (const b of all) {
      if (b.id !== boardId) await sys((tx) => releaseBoardLease(tx, b.lease));
    }
    await tdb.pool.query('UPDATE company_boards SET due_at = $1 WHERE retired_at IS NULL', [T0]);
    await tdb.pool.query('UPDATE company_boards SET due_at = $1 WHERE id = $2', [
      days(30),
      boardId,
    ]);
    const claimed = await sys((tx) =>
      claimLeasedBoards(tx, { worker: 'w9', limit: 10, leaseSeconds: 120, now: days(1) }),
    );
    expect(claimed.map((b) => b.id)).toEqual([elsewhere]);
    expect(second).not.toBe(elsewhere);
    // After the hold ends the host is claimable again.
    const after = await sys((tx) =>
      claimLeasedBoards(tx, { worker: 'w9', limit: 10, leaseSeconds: 120, now: days(8) }),
    );
    expect(after.map((b) => b.id)).toContain(second);
  });

  it('T-950 AC 4 only lengthens a hold, and a budget deferral releases the board at the retry time', async () => {
    await sys((tx) =>
      holdHost(tx, {
        hostKey: 'careers.acme.test',
        until: days(3),
        reason: 'hourly_cap',
        setBy: 'a',
        now: T0,
      }),
    );
    await sys((tx) =>
      holdHost(tx, {
        hostKey: 'careers.acme.test',
        until: days(1),
        reason: 'budget_paused',
        setBy: 'b',
        now: T0,
      }),
    );
    const held = (
      await tdb.pool.query<{ until: Date; reason: string; set_by: string }>(
        'SELECT until, reason, set_by FROM crawl_host_holds',
      )
    ).rows[0];
    expect([held?.until.getTime(), held?.reason, held?.set_by]).toEqual([
      days(3).getTime(),
      'hourly_cap',
      'a',
    ]);
    await tdb.pool.query('DELETE FROM crawl_host_holds');
    const lease = (await claim('w1', T0)) as BoardLease;
    await sys((tx) => releaseBoardLease(tx, lease, days(2)));
    const r = await row();
    expect([r?.leased_by, r?.due_at?.getTime()]).toEqual([null, days(2).getTime()]);
  });

  it('T-950 AC 4 keeps the event log append-only', async () => {
    await record((await claim('w1', T0)) as BoardLease, pause, T0);
    await expect(
      tdb.pool.query('UPDATE crawl_board_events SET kind = $1', ['resumed']),
    ).rejects.toThrow();
    await expect(tdb.pool.query('DELETE FROM crawl_board_events')).rejects.toThrow();
    await expect(tdb.pool.query('TRUNCATE crawl_board_events')).rejects.toThrow();
    expect(await events()).toHaveLength(1);
  });

  it('T-950 AC 2 fences the health pass: a stalled probe cannot overwrite the next holder', async () => {
    await tdb.pool.query(
      'UPDATE company_boards SET last_checked_at = NULL, due_at = NULL WHERE id = $1',
      [boardId],
    );
    const first = await sys((tx) =>
      claimBoardsForHealthProbe(tx, 5, { worker: 'h1', seconds: 60 }),
    );
    expect(first).toHaveLength(1);
    const stale = first[0]?.lease as BoardLease;
    // The lease runs out and another pass claims the board (the claim reads the database clock).
    await tdb.pool.query(
      "UPDATE company_boards SET lease_until = now() - interval '1 minute', last_checked_at = NULL WHERE id = $1",
      [boardId],
    );
    const second = await sys((tx) =>
      claimBoardsForHealthProbe(tx, 5, { worker: 'h2', seconds: 60 }),
    );
    const fresh = second[0]?.lease as BoardLease;
    expect(fresh.seq).toBe(stale.seq + 1);
    await sys((tx) => recordHealthProbe(tx, boardId, { kind: 'ok', etag: 'new' }, fresh));
    await expect(
      sys((tx) => recordHealthProbe(tx, boardId, { kind: 'gone' }, stale)),
    ).rejects.toBeInstanceOf(LeaseLost);
    const r = (
      await tdb.pool.query<{
        health: string;
        etag: string;
        failure_count: number;
        leased_by: string | null;
      }>('SELECT health, etag, failure_count, leased_by FROM company_boards WHERE id = $1', [
        boardId,
      ])
    ).rows[0];
    expect(r).toEqual({ health: 'ok', etag: 'new', failure_count: 0, leased_by: null });
  });

  it('T-950 AC 4 does not hand a paused board to the health pass', async () => {
    await record((await claim('w1', T0)) as BoardLease, pause, T0);
    await tdb.pool.query(
      'UPDATE company_boards SET due_at = NULL, last_checked_at = NULL WHERE id = $1',
      [boardId],
    );
    expect(await sys((tx) => claimBoardsForHealthProbe(tx, 5))).toEqual([]);
  });
});
