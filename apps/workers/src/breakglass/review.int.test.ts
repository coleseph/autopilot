/**
 * Break-glass review on real Postgres (T-512 part 2c-2c): users named in the login's pgaudit lines get a
 * `breakglass.use` row in their own audit log; bulk reads, writes and unparsed lines page; stale logs fail.
 */
import { recordBreakglassUse, type DataAccess } from '@autopilot/db';
import {
  createTestDatabase,
  DATABASE_URL,
  type TestDatabase,
  loginDataAccess,
} from '@autopilot/db/testing';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it as vitestIt } from 'vitest';
import { reviewBreakglassSession, type PgauditSource } from './review.js';

import { testTraceOrigin } from '@autopilot/contracts/testing';
import { originIt } from '@autopilot/observability/testing';

const it = originIt(vitestIt);
describe.skipIf(DATABASE_URL === undefined)('break-glass review (T-512 2c-2c)', () => {
  let tdb: TestDatabase;
  let data: DataAccess;
  const alice = randomUUID();
  const bob = randomUUID();
  const ghost = randomUUID();
  const staff = randomUUID();
  const base = {
    requestId: randomUUID(),
    incidentId: 'INC-1042',
    requesterId: staff,
    window: { from: new Date('2026-12-19T13:00:00Z'), to: new Date('2026-12-19T14:00:00Z') },
  };
  const login = 'autopilot_breakglass_login';
  const line = (stmt: string, klass = 'READ', object = 'public.applications', user = login) =>
    `2026-12-19 13:10:00 UTC:10.0.1.5(1):${user}@autopilot:[9]:LOG:  AUDIT: SESSION,1,1,${klass},SELECT,TABLE,${object},"${stmt}",<not logged>`;
  const source = (lines: string[], coveredUntil = base.window.to): PgauditSource => ({
    fetch: () => Promise.resolve({ lines, coveredUntil }),
  });
  const pages: string[] = [];
  const deps = (lines: string[], coveredUntil?: Date) => ({
    data,
    source: source(lines, coveredUntil),
    page: (m: string) => pages.push(m),
  });
  const rows = async (user: string) =>
    (
      await tdb.pool.query<{ actor: string; target_id: string; reason: string }>(
        "SELECT actor, target_id, reason FROM audit_events WHERE user_id = $1 AND action = 'breakglass.use'",
        [user],
      )
    ).rows;

  beforeAll(async () => {
    tdb = await createTestDatabase();
    data = await loginDataAccess(tdb, 'worker', { max: 4 });
    for (const id of [alice, bob])
      await tdb.pool.query('INSERT INTO users (id, workos_user_id, email) VALUES ($1,$2,$3)', [
        id,
        `wos_${id}`,
        `${id}@example.test`,
      ]);
    await tdb.pool.query(
      "INSERT INTO staff_users (id, auth_subject, email, role) VALUES ($1,'sub-s','s@corp.test','admin')",
      [staff],
    );
  });
  afterAll(async () => {
    await data.close();
    await tdb.drop();
  });

  it('notifies each user named by a read, once per request, and ignores other users and unknown ids', async () => {
    const lines = [
      line(`select * from applications where user_id = '${alice}'`),
      line(
        `select * from profiles where user_id = '${alice}' or user_id = '${bob}'`,
        'READ',
        'public.profiles',
      ),
      line(`select * from applications where user_id = '${ghost}'`),
      line(
        `select * from applications where user_id = '${randomUUID()}'`,
        'READ',
        'public.applications',
        'autopilot_app',
      ),
    ];
    const first = await reviewBreakglassSession(deps(lines), base);
    expect(first).toMatchObject({ statements: 3, usersNotified: 2, needsHuman: false });
    expect(first.findings).toEqual({ bulkReads: [], nonReads: 0, unparsed: 0 });
    expect(await rows(alice)).toEqual([
      { actor: `support:${staff}`, target_id: base.requestId, reason: 'INC-1042' },
    ]);
    expect((await rows(bob)).length).toBe(1);
    // A re-run adds nothing.
    expect((await reviewBreakglassSession(deps(lines), base)).usersNotified).toBe(0);
    expect((await rows(alice)).length).toBe(1);
    expect(pages).toEqual([]);
  });

  it('pages on a bulk read, a write and an unparsed line, and says who must decide', async () => {
    const req = { ...base, requestId: randomUUID(), incidentId: 'INC-2000' };
    const out = await reviewBreakglassSession(
      deps([
        line('select * from applications'),
        line('update applications set state = 1', 'WRITE'),
        `2026-12-19 13:10:00 UTC:10.0.1.5(1):${login}@autopilot:[9]:LOG:  AUDIT: SESSION,1,1,READ,SELECT,TABLE,"cut`,
      ]),
      req,
    );
    expect(out).toMatchObject({ statements: 2, usersNotified: 0, needsHuman: true });
    expect(out.findings).toEqual({ bulkReads: ['applications'], nonReads: 1, unparsed: 1 });
    expect(pages).toHaveLength(1);
    expect(pages[0]).toContain('INC-2000');
    expect(pages[0]).not.toMatch(/select|update/iu);
  });

  it('does not call a read of a global table a bulk read', async () => {
    const out = await reviewBreakglassSession(
      deps([line('select * from jobs', 'READ', 'public.jobs')]),
      { ...base, requestId: randomUUID(), incidentId: 'INC-3000' },
    );
    expect(out.needsHuman).toBe(false);
  });

  it('fails instead of reporting nothing when the logs have not caught up', async () => {
    const stale = new Date(base.window.to.getTime() - 11 * 60_000);
    await expect(reviewBreakglassSession(deps([], stale), base)).rejects.toThrow(/caught up/u);
    const ok = new Date(base.window.to.getTime() - 5 * 60_000);
    await expect(reviewBreakglassSession(deps([], ok), base)).resolves.toMatchObject({
      statements: 0,
    });
  });

  describe('app_breakglass_record_use', () => {
    const call = (fn: Parameters<DataAccess['withSystemTx']>[1], scope = 'breakglass_review') =>
      data.withSystemTx(
        { scope: scope as 'breakglass_review', reason: 't', trace: testTraceOrigin() },
        fn,
      );
    const use = (over: Record<string, string> = {}) => ({
      userId: alice,
      requesterId: staff,
      requestId: randomUUID(),
      incidentId: 'INC-4000',
      ...over,
    });

    it('needs the breakglass_review scope', async () => {
      const msg = await failure(call((tx) => recordBreakglassUse(tx, use()), 'discovery'));
      expect(msg).toContain('breakglass_review scope required');
    });

    it('refuses an unknown requester and a malformed incident id', async () => {
      expect(
        await failure(call((tx) => recordBreakglassUse(tx, use({ requesterId: randomUUID() })))),
      ).toContain('unknown staff member');
      expect(
        await failure(call((tx) => recordBreakglassUse(tx, use({ incidentId: "x'; drop" })))),
      ).toContain('invalid incident id');
    });

    it('answers false for an unknown user and true once per request for a known one', async () => {
      expect(await call((tx) => recordBreakglassUse(tx, use({ userId: randomUUID() })))).toBe(
        false,
      );
      const u = use({ requestId: randomUUID() });
      expect(await call((tx) => recordBreakglassUse(tx, u))).toBe(true);
      expect(await call((tx) => recordBreakglassUse(tx, u))).toBe(false);
    });

    it('is not callable by the app role', async () => {
      await expect(
        tdbAs(
          'autopilot_app',
          `SELECT app_breakglass_record_use('${alice}','${staff}','${randomUUID()}','INC-5000')`,
        ),
      ).rejects.toThrow(/permission denied/u);
    });
  });

  /** The database's own message: drizzle wraps it as the `cause` of a "Failed query" error. */
  async function failure(p: Promise<unknown>): Promise<string> {
    try {
      await p;
    } catch (e) {
      const err = e as { message: string; cause?: { message: string } };
      return err.cause?.message ?? err.message;
    }
    return 'did not fail';
  }

  async function tdbAs(role: string, query: string) {
    const client = await tdb.pool.connect();
    try {
      await client.query(`SET ROLE ${role}`);
      return await client.query(query);
    } finally {
      await client.query('RESET ROLE');
      client.release();
    }
  }
});
