/**
 * T-894 part 4, real Postgres: the staff functions of D2. An administrator confirms a board or
 * withdraws its confirmation with a ticket; hiding is immediate, the audit row names the staff
 * member and no user, a withdrawal lasts against the import and the domain check, and the list
 * counts people without naming them.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { testTraceOrigin } from '@autopilot/contracts/testing';
import { setBoardConfirmation } from './board-confirmation.js';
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

describe.skipIf(DATABASE_URL === undefined)('T-894 staff confirm and withdraw a board', () => {
  let tdb: TestDatabase;
  let worker: Database;
  const admin = randomUUID();
  const agent = randomUUID();
  const trace = testTraceOrigin().traceId;
  const q = async <T extends Record<string, unknown>>(text: string, values: unknown[] = []) =>
    (await tdb.pool.query<T>(text, values)).rows;
  const as = <T>(who: string, fn: Parameters<typeof withSupportTx<T>>[2]) =>
    withSupportTx(createDatabase(tdb.pool), { staffId: who, traceId: trace }, fn);
  const sys = <T>(fn: Parameters<typeof withSystemTx<T>>[2]) =>
    withSystemTx(worker, { scope: 'discovery', reason: 'test', trace: testTraceOrigin() }, fn);

  async function board(slug: string, via: string | null = null): Promise<string> {
    const c = await q<{ id: string }>(
      `INSERT INTO companies (name, normalized_name) VALUES ($1, $1) RETURNING id`,
      [slug],
    );
    const r = await q<{ id: string }>(
      `INSERT INTO company_boards (company_id, ats, slug, confirmed_via, discovered_via)
       VALUES ($1, 'greenhouse', $2, $3, 'user') RETURNING id`,
      [c[0]?.id, slug, via],
    );
    return r[0]?.id ?? '';
  }
  const state = async (id: string) =>
    (
      await q<{ via: string | null; blocked: boolean; pending: boolean }>(
        `SELECT confirmed_via AS via, confirm_blocked_at IS NOT NULL AS blocked,
                confirm_pending_at IS NOT NULL AS pending FROM company_boards WHERE id = $1`,
        [id],
      )
    )[0];

  beforeAll(async () => {
    tdb = await createTestDatabase();
    worker = await loginDatabase(tdb, 'worker');
    await q(
      `INSERT INTO staff_users (id, auth_subject, email, role, disabled_at) VALUES
         ($1, 'bs-1', 'admin@corp.test', 'admin', NULL), ($2, 'bs-2', 'agent@corp.test', 'support', NULL)`,
      [admin, agent],
    );
  });
  afterAll(async () => {
    await tdb.drop();
  });

  it('T-894 AC 4: only an active administrator with a ticket can decide, and the audit row names them', async () => {
    const id = await board('decide-a');
    await expect(as(agent, (tx) => tx.confirmBoard(id, null, 'SUP-1'))).rejects.toSatisfy(
      (e) => pgCode(e) === '42501',
    );
    await expect(as(agent, (tx) => tx.unconfirmBoard(id, 'SUP-1'))).rejects.toSatisfy(
      (e) => pgCode(e) === '42501',
    );
    await expect(as(admin, (tx) => tx.confirmBoard(id, null, 'no ticket!'))).rejects.toSatisfy(
      (e) => pgCode(e) === '23514',
    );
    expect(await state(id)).toEqual({ via: null, blocked: false, pending: false });
    expect(await as(admin, (tx) => tx.confirmBoard(id, null, 'SUP-2'))).toBe(true);
    expect(await state(id)).toEqual({ via: 'staff', blocked: false, pending: true });
    const audit = await q<{
      user_id: string | null;
      actor: string;
      action: string;
      reason: string;
    }>(`SELECT user_id, actor, action, reason FROM audit_events WHERE target_id = $1`, [id]);
    expect(audit).toEqual([
      {
        user_id: null,
        actor: `support:${admin}`,
        action: 'board.confirmed',
        reason: 'ticket=SUP-2',
      },
    ]);
  });

  it('T-894 AC 4: withdrawing hides the job from everybody at once, before any worker runs, and a worker then moves the jobs', async () => {
    const id = await board('hide-a', 'import');
    const job = await q<{ id: string }>(
      `INSERT INTO jobs (title, company_id, board_id, terms_flags)
       SELECT 'Engineer', company_id, id, $2::jsonb FROM company_boards WHERE id = $1 RETURNING id`,
      [id, JSON.stringify(TEST_TERMS_FLAGS)],
    );
    expect(await as(admin, (tx) => tx.unconfirmBoard(id, 'SUP-3'))).toBe(true);
    expect(await state(id)).toEqual({ via: null, blocked: true, pending: true });
    const listed = await as(admin, (tx) => tx.listUnconfirmedBoards(50));
    expect(listed.find((b) => b.boardId === id)).toMatchObject({ blocked: true, pending: true });
    // The worker's part: its own company, the jobs follow, and the pending mark goes.
    const before = await q<{ c: string }>('SELECT company_id AS c FROM jobs WHERE id = $1', [
      job[0]?.id,
    ]);
    await sys((tx) =>
      import('./board-unconfirm.js').then((m) =>
        m.withdrawBoardConfirmation(tx, id, {
          company: 'hide-a',
          normalizedName: 'hide a',
          blockedByStaff: true,
        }),
      ),
    );
    const after = await q<{ c: string }>('SELECT company_id AS c FROM jobs WHERE id = $1', [
      job[0]?.id,
    ]);
    expect(after[0]?.c).not.toBe(before[0]?.c);
    expect(await state(id)).toEqual({ via: null, blocked: true, pending: false });
  });

  it('T-894 AC 4: a withdrawal lasts: neither the import nor the domain check confirms the board again, staff do', async () => {
    const id = await board('lasts-a', 'domain_link');
    await as(admin, (tx) => tx.unconfirmBoard(id, 'SUP-4'));
    expect(await sys((tx) => setBoardConfirmation(tx, id, 'import', null))).toBe('blocked');
    expect(await sys((tx) => setBoardConfirmation(tx, id, 'domain_link', null))).toBe('blocked');
    expect((await state(id))?.via).toBeNull();
    expect(await as(admin, (tx) => tx.confirmBoard(id, null, 'SUP-5'))).toBe(true);
    expect(await state(id)).toEqual({ via: 'staff', blocked: false, pending: true });
  });

  it('T-894 AC 4: confirming for a company attaches the board to it, and a missing company or board answers false', async () => {
    const id = await board('attach-a');
    const real = await q<{ id: string }>(
      `INSERT INTO companies (name, normalized_name) VALUES ('Real', 'real') RETURNING id`,
    );
    expect(await as(admin, (tx) => tx.confirmBoard(id, randomUUID(), 'SUP-6'))).toBe(false);
    expect(await as(admin, (tx) => tx.confirmBoard(randomUUID(), null, 'SUP-6'))).toBe(false);
    expect(await as(admin, (tx) => tx.confirmBoard(id, real[0]?.id ?? null, 'SUP-6'))).toBe(true);
    expect(
      (
        await q<{ c: string }>('SELECT confirm_company_id AS c FROM company_boards WHERE id = $1', [
          id,
        ])
      )[0]?.c,
    ).toBe(real[0]?.id);
  });

  it('T-894 AC 4: the list counts the people who added a board and never names them', async () => {
    const id = await board('people-a');
    for (const n of [1, 2]) {
      const u = await q<{ id: string }>(
        `INSERT INTO users (workos_user_id, email, status) VALUES ($1, $2, 'active') RETURNING id`,
        [`w-${randomUUID()}`, `p${n}-${randomUUID()}@x.test`],
      );
      await q('INSERT INTO user_boards (user_id, board_id) VALUES ($1, $2)', [u[0]?.id, id]);
    }
    const row = (await as(admin, (tx) => tx.listUnconfirmedBoards(200))).find(
      (b) => b.boardId === id,
    );
    expect(row?.people).toBe(2);
    expect(Object.keys(row ?? {}).sort()).toEqual(
      [
        'addedAt',
        'ats',
        'blocked',
        'boardId',
        'companyName',
        'pending',
        'people',
        'slug',
        'url',
      ].sort(),
    );
    await expect(as(agent, (tx) => tx.listUnconfirmedBoards(10))).rejects.toSatisfy(
      (e) => pgCode(e) === '42501',
    );
  });

  it('T-894 AC 4: a staff member can make 20 decisions an hour, not 21', async () => {
    const id = await board('limit-a');
    const used = (
      await q<{ n: string }>(
        `SELECT count(*)::text AS n FROM audit_events WHERE actor = $1 AND action LIKE 'board.%'`,
        [`support:${admin}`],
      )
    )[0]?.n;
    for (let i = Number(used); i < 20; i += 1)
      await as(admin, (tx) => tx.confirmBoard(id, null, `L-${i}`));
    await expect(as(admin, (tx) => tx.confirmBoard(id, null, 'L-over'))).rejects.toSatisfy(
      (e) => pgCode(e) === '42501',
    );
  });
});
