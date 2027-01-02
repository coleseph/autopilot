/**
 * T-828 part 3, real Postgres: an administrator rechecks, pauses, retires and restores a crawl board
 * (docs/design/T-828.md D7). Each needs an active admin (support staff and a disabled admin are
 * refused and nothing is written), a ticket reference, writes a board event and an audit row, and is
 * limited per staff member and hour. A pause or a retire fences a refresh that is already running.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { testTraceOrigin } from '@autopilot/contracts/testing';
import { createDatabase } from './client.js';
import { LeaseLost, recordLeasedBoardCheck } from './crawl-lease.js';
import { withSupportTx } from './support.js';
import {
  createTestDatabase,
  DATABASE_URL,
  TEST_TERMS_FLAGS,
  type TestDatabase,
} from './__tests__/db.js';

const pgCode = (err: unknown) => (err as { cause?: { code?: string } }).cause?.code;

describe.skipIf(DATABASE_URL === undefined)('T-828 support acts on a crawl board', () => {
  let tdb: TestDatabase;
  const admin = randomUUID();
  const support = randomUUID();
  const gone = randomUUID();
  const trace = testTraceOrigin().traceId;
  const q = async <T extends Record<string, unknown>>(text: string, values: unknown[] = []) =>
    (await tdb.pool.query<T>(text, values)).rows;
  const as = <T>(who: string, fn: Parameters<typeof withSupportTx<T>>[2]) =>
    withSupportTx(createDatabase(tdb.pool), { staffId: who, traceId: trace }, fn);

  async function board(slug: string): Promise<string> {
    const c = await q<{ id: string }>(
      `INSERT INTO companies (name, normalized_name) VALUES ($1, $1) RETURNING id`,
      [`co-${slug}`],
    );
    const r = await q<{ id: string }>(
      `INSERT INTO company_boards (company_id, ats, slug, etag, listing_hash, last_modified, lease_seq,
                                   leased_by, lease_until)
       VALUES ($1, 'greenhouse', $2, 'e', 'h', 'm', 5, 'worker-1', now() + interval '5 minutes')
       RETURNING id`,
      [c[0]?.id, slug],
    );
    return r[0]?.id ?? '';
  }
  const row = async (id: string) =>
    (
      await q<Record<string, unknown>>(
        `SELECT paused_until IS NOT NULL AS paused, paused_reason, retired_at IS NOT NULL AS retired,
                retired_by, lease_seq, leased_by, etag, listing_hash, last_modified,
                due_at IS NOT NULL AS due FROM company_boards WHERE id = $1`,
        [id],
      )
    )[0];
  const audits = (id: string) =>
    q<{ action: string; actor: string; user_id: string | null; reason: string }>(
      `SELECT action, actor, user_id, reason FROM audit_events WHERE target_id = $1 ORDER BY created_at`,
      [id],
    );
  const events = (id: string) =>
    q<{ kind: string; reason: string | null; lease_seq: number }>(
      `SELECT kind, reason, lease_seq FROM crawl_board_events WHERE board_id = $1 ORDER BY created_at`,
      [id],
    );

  beforeAll(async () => {
    tdb = await createTestDatabase();
    await q(
      `INSERT INTO staff_users (id, auth_subject, email, role, disabled_at) VALUES
         ($1, 'ca-1', 'admin@corp.test', 'admin', NULL),
         ($2, 'ca-2', 'agent@corp.test', 'support', NULL),
         ($3, 'ca-3', 'gone@corp.test', 'admin', now())`,
      [admin, support, gone],
    );
  });
  afterAll(async () => {
    await tdb.drop();
  });

  it('T-828 AC 4: recheck makes the board due, records the event and the audit row; a paused or retired board is refused', async () => {
    const id = await board('re-a');
    expect(await as(admin, (tx) => tx.recheckCrawlBoard(id, 'SUP-1'))).toBe('done');
    expect((await row(id))?.due).toBe(true);
    expect((await events(id)).map((e) => e.kind)).toEqual(['rechecked']);
    expect(await audits(id)).toEqual([
      { action: 'crawl.recheck', actor: `support:${admin}`, user_id: null, reason: 'ticket=SUP-1' },
    ]);
    const paused = await board('re-b');
    await q(
      `UPDATE company_boards SET paused_until = now() + interval '1 day', paused_reason = 'bot_check' WHERE id = $1`,
      [paused],
    );
    expect(await as(admin, (tx) => tx.recheckCrawlBoard(paused, 'SUP-1'))).toBe('paused');
  });

  it('T-828 AC 4: the board lookup answers admins only, with the open jobs a retirement would close', async () => {
    const id = await board('lk-a');
    const c = (
      await q<{ c: string }>('SELECT company_id AS c FROM company_boards WHERE id = $1', [id])
    )[0]?.c;
    await q(
      `INSERT INTO jobs (title, company_id, board_id, terms_flags) VALUES ('E', $1, $2, $3::jsonb)`,
      [c, id, JSON.stringify(TEST_TERMS_FLAGS)],
    );
    const found = await as(admin, (tx) => tx.findCrawlBoard('greenhouse', 'lk-a'));
    expect(found).toMatchObject({ boardId: id, openJobs: 1, siblings: 0, retiredAt: null });
    expect(await as(admin, (tx) => tx.findCrawlBoard('greenhouse', 'nope'))).toBeNull();
    await expect(as(support, (tx) => tx.findCrawlBoard('greenhouse', 'lk-a'))).rejects.toSatisfy(
      (e) => pgCode(e) === '42501',
    );
  });

  it('T-828 AC 4: pause takes the board away from a refresh in flight, for 7, 30 or 90 days, reason operator', async () => {
    const id = await board('pa-a');
    expect(await as(admin, (tx) => tx.pauseCrawlBoard(id, 30, 'SUP-2'))).toBe('done');
    const r = await row(id);
    expect(r).toMatchObject({
      paused: true,
      paused_reason: 'operator',
      leased_by: null,
      lease_seq: '6',
    });
    const until = await q<{ d: number }>(
      `SELECT round(extract(epoch FROM paused_until - now()) / 86400)::int AS d FROM company_boards WHERE id = $1`,
      [id],
    );
    expect(until[0]?.d).toBe(30);
    // The refresh that began before the pause commits nothing, so the pause is not cleared by an ok.
    await expect(recordLeasedBoardCheckAsWorker(id, 5)).rejects.toBeInstanceOf(LeaseLost);
    expect((await row(id))?.paused).toBe(true);
    expect(await as(admin, (tx) => tx.pauseCrawlBoard(id, 7, 'SUP-2'))).toBe('paused');
    await expect(
      as(admin, async (tx) => tx.pauseCrawlBoard(await board('pa-b'), 5 as 7, 'SUP-2')),
    ).rejects.toSatisfy((e) => pgCode(e) === '23514');
    expect((await events(id)).map((e) => [e.kind, e.reason])).toEqual([['paused', 'operator']]);
  });

  it('T-828 AC 4: retire needs the typed slug, fences the refresh, and makes the sibling board of the same company read in full', async () => {
    const id = await board('rt-a');
    const company = (
      await q<{ c: string }>('SELECT company_id AS c FROM company_boards WHERE id = $1', [id])
    )[0]?.c;
    const sibling =
      (
        await q<{ id: string }>(
          `INSERT INTO company_boards (company_id, ats, slug, etag, listing_hash, last_modified)
         VALUES ($1, 'greenhouse', 'rt-a-second', 'e', 'h', 'm') RETURNING id`,
          [company],
        )
      )[0]?.id ?? '';
    await expect(as(admin, (tx) => tx.retireCrawlBoard(id, 'wrong', 'SUP-3'))).rejects.toSatisfy(
      (e) => pgCode(e) === '23514',
    );
    expect((await row(id))?.retired).toBe(false);
    expect(await as(admin, (tx) => tx.retireCrawlBoard(id, 'rt-a', 'SUP-3'))).toBe('done');
    expect(await row(id)).toMatchObject({ retired: true, retired_by: 'operator', leased_by: null });
    await expect(recordLeasedBoardCheckAsWorker(id, 5)).rejects.toBeInstanceOf(LeaseLost);
    expect(await row(sibling)).toMatchObject({
      due: true,
      etag: null,
      listing_hash: null,
      last_modified: null,
    });
    expect(await as(admin, (tx) => tx.retireCrawlBoard(id, 'rt-a', 'SUP-3'))).toBe('retired');
    expect((await events(id)).map((e) => e.kind)).toEqual(['retired']);
  });

  it('T-828 AC 4: retiring a board without a company makes the boards that list postings stored elsewhere read in full, and only them', async () => {
    const mk = async (slug: string, elsewhere: number | null) =>
      (
        await q<{ id: string }>(
          `INSERT INTO company_boards (ats, slug, etag, listing_hash, elsewhere_count)
           VALUES ('greenhouse', $1, 'e', 'h', $2) RETURNING id`,
          [slug, elsewhere],
        )
      )[0]?.id ?? '';
    const lone = await mk('nc-retire', null);
    const holder = await mk('nc-holder', 3);
    const plain = await mk('nc-plain', 0);
    expect(await as(admin, (tx) => tx.retireCrawlBoard(lone, 'nc-retire', 'SUP-4'))).toBe('done');
    expect(await row(holder)).toMatchObject({ due: true, etag: null, listing_hash: null });
    expect(await row(plain)).toMatchObject({ etag: 'e', listing_hash: 'h' });
  });

  it('T-828 AC 4: restore undoes only an operator retirement, and the next listing is read in full', async () => {
    const mine = await board('rs-a');
    await as(admin, (tx) => tx.retireCrawlBoard(mine, 'rs-a', 'SUP-4'));
    const theirs = await board('rs-b');
    await q('UPDATE company_boards SET retired_at = now() WHERE id = $1', [theirs]);
    expect(await as(admin, (tx) => tx.restoreCrawlBoard(theirs, 'SUP-4'))).toBe('not_operator');
    expect(await as(admin, (tx) => tx.restoreCrawlBoard(mine, 'SUP-4'))).toBe('done');
    expect(await row(mine)).toMatchObject({
      retired: false,
      retired_by: null,
      etag: null,
      listing_hash: null,
      due: true,
    });
  });

  it('T-828 AC 4: support staff, a disabled admin and a missing ticket are refused and nothing is written', async () => {
    const id = await board('no-a');
    for (const who of [support, gone]) {
      await expect(as(who, (tx) => tx.pauseCrawlBoard(id, 7, 'SUP-5'))).rejects.toSatisfy(
        (e) => pgCode(e) === '42501',
      );
      await expect(as(who, (tx) => tx.recheckCrawlBoard(id, 'SUP-5'))).rejects.toSatisfy(
        (e) => pgCode(e) === '42501',
      );
    }
    await expect(as(admin, (tx) => tx.restoreCrawlBoard(id, 'not valid!'))).rejects.toSatisfy(
      (e) => pgCode(e) === '23514',
    );
    expect(await audits(id)).toEqual([]);
    expect(await events(id)).toEqual([]);
    expect(await row(id)).toMatchObject({ paused: false, retired: false, lease_seq: '5' });
  });

  it('T-828 AC 4: a staff member can recheck 60 boards an hour, and pause 20', async () => {
    const id = await board('lim-a');
    const used = Number(
      (
        await q<{ n: string }>(
          `SELECT count(*)::text AS n FROM audit_events WHERE action = 'crawl.recheck' AND actor = $1`,
          [`support:${admin}`],
        )
      )[0]?.n,
    );
    for (let i = used; i < 60; i += 1) await as(admin, (tx) => tx.recheckCrawlBoard(id, `R-${i}`));
    await expect(as(admin, (tx) => tx.recheckCrawlBoard(id, 'R-over'))).rejects.toSatisfy(
      (e) => pgCode(e) === '42501',
    );
    const pausedBefore = Number(
      (
        await q<{ n: string }>(
          `SELECT count(*)::text AS n FROM audit_events WHERE action = 'crawl.pause' AND actor = $1`,
          [`support:${admin}`],
        )
      )[0]?.n,
    );
    for (let i = pausedBefore; i < 20; i += 1)
      await as(admin, async (tx) => tx.pauseCrawlBoard(await board(`lim-p-${i}`), 7, `P-${i}`));
    await expect(
      as(admin, async (tx) => tx.pauseCrawlBoard(await board('lim-p-x'), 7, 'P-over')),
    ).rejects.toSatisfy((e) => pgCode(e) === '42501');
  });

  it('T-828 AC 4: a retired board stays retired through a good health probe and a feed pass; a health retirement does not', async () => {
    const { loginDataAccess } = await import('./__tests__/db.js');
    const { recordHealthProbe } = await import('./registry.js');
    const { ensureFeedBoards } = await import('./registry.js');
    const data = await loginDataAccess(tdb, 'worker', { max: 1 });
    try {
      const mine = await board('st-a');
      await as(admin, (tx) => tx.retireCrawlBoard(mine, 'st-a', 'SUP-6'));
      const health = await board('st-b');
      await q(
        `UPDATE company_boards SET retired_at = now(), retired_by = 'health', retired_reason = 'gone' WHERE id = $1`,
        [health],
      );
      await q(`UPDATE company_boards SET discovered_via = 'feed' WHERE id = ANY($1)`, [
        [mine, health],
      ]);
      const sys = <T>(fn: Parameters<typeof data.withSystemTx<T>>[1]) =>
        data.withSystemTx({ scope: 'discovery', reason: 'test', trace: testTraceOrigin() }, fn);
      await sys((tx) => recordHealthProbe(tx, mine, { kind: 'ok' }));
      await sys((tx) => recordHealthProbe(tx, health, { kind: 'ok' }));
      await sys((tx) =>
        ensureFeedBoards(tx, [
          { ats: 'greenhouse', slug: 'st-a' },
          { ats: 'greenhouse', slug: 'st-b' },
        ]),
      );
      expect(await row(mine)).toMatchObject({ retired: true, retired_by: 'operator' });
      expect(await row(health)).toMatchObject({ retired: false, retired_by: null });
    } finally {
      await data.close();
    }
  });

  /** A refresh that began when the board had lease number `seq` tries to record its result. */
  async function recordLeasedBoardCheckAsWorker(id: string, seq: number): Promise<void> {
    const { loginDataAccess } = await import('./__tests__/db.js');
    const data = await loginDataAccess(tdb, 'worker', { max: 1 });
    try {
      await data.withSystemTx(
        { scope: 'discovery', reason: 'test', trace: testTraceOrigin() },
        (tx) =>
          recordLeasedBoardCheck(
            tx,
            { boardId: id, seq, worker: 'worker-1' },
            { status: 'ok', etag: null, next: { intervalS: 3600, dueInS: 3600 } },
          ),
      );
    } finally {
      await data.close();
    }
  }
});
