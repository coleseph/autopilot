/**
 * T-962 on real Postgres: hiding takes a role out of the hider's search and nobody else's, and Undo
 * puts it back (AC 4); saved roles list newest first; a mark follows a merged role to its survivor;
 * one person never sees another's marks; the per-person limit holds.
 */
import { AppError, type JobSearchResult } from '@autopilot/contracts';
import {
  backfillRolesBatch,
  mergeRoles,
  ROLE_MARK_LIMIT,
  setRoleMark,
  type DataAccess,
} from '@autopilot/db';
import { sql } from 'drizzle-orm';
import {
  createTestDatabase,
  DATABASE_URL,
  TEST_TERMS_FLAGS,
  type TestDatabase,
  loginDataAccess,
} from '@autopilot/db/testing';
import { currentOrigin } from '@autopilot/observability';
import { originHook, originIt } from '@autopilot/observability/testing';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it as vitestIt } from 'vitest';
import { createJobSearchService } from '../job-search/service.js';
import { createRoleMarkService } from './service.js';

const it = originIt(vitestIt);
const KEYS = { cursor: Buffer.alloc(32, 7), filter: Buffer.alloc(32, 9) };
const A = randomUUID();
const B = randomUUID();

describe.skipIf(DATABASE_URL === undefined)('role marks (T-962)', () => {
  let tdb: TestDatabase;
  let app: DataAccess;
  let worker: DataAccess;
  let board: string;
  let company: string;
  const marks = createRoleMarkService();
  const search = createJobSearchService(KEYS);
  const q = (text: string, args: unknown[] = []) => tdb.pool.query<{ id: string }>(text, args);

  const newRole = async (title: string): Promise<string> => {
    const job = (
      await q(
        `INSERT INTO jobs (company_id, board_id, external_id, title, normalized_title, location,
                           description_text, terms_flags, first_seen_at, last_seen_at, posted_at,
                           content_changed_at)
         VALUES ($1, $2, $3, $4, lower($4), 'Austin, TX', 'We build things.', $5::jsonb, now(), now(), now(), now())
         RETURNING id`,
        [company, board, randomUUID(), title, JSON.stringify(TEST_TERMS_FLAGS)],
      )
    ).rows[0]?.id;
    for (;;) {
      const n = await worker.withSystemTx(
        { scope: 'discovery', reason: 'test', trace: currentOrigin() },
        (t) => backfillRolesBatch(t, { limit: 200, traceId: currentOrigin().traceId }),
      );
      if (n === 0) break;
    }
    return (await q('SELECT role_id AS id FROM jobs WHERE id = $1', [job])).rows[0]?.id ?? '';
  };
  const find = (user: string, text: string): Promise<JobSearchResult> =>
    app.withUserTx(user, (tx) => search.search({ q: text }, { userId: user, tx }));
  const set = (user: string, role: string, kind: 'saved' | 'hidden', on: boolean) =>
    app.withUserTx(user, (tx) => marks.set(tx, user, role, kind, on));
  const listed = (user: string, kind: 'saved' | 'hidden') =>
    app.withUserTx(user, (tx) => marks.marked(tx, user, kind));

  beforeAll(
    originHook(async () => {
      tdb = await createTestDatabase();
      app = await loginDataAccess(tdb, 'app');
      worker = await loginDataAccess(tdb, 'worker', { max: 4 });
      for (const [u, n] of [
        [A, 'a'],
        [B, 'b'],
      ] as const)
        await q('INSERT INTO users (id, workos_user_id, email) VALUES ($1, $2, $3)', [
          u,
          `w_${n}${u.slice(0, 6)}`,
          `${n}@x.test`,
        ]);
      company =
        (await q(`INSERT INTO companies (name) VALUES ('Acme') RETURNING id`)).rows[0]?.id ?? '';
      board =
        (
          await q(
            `INSERT INTO company_boards (ats, slug, company_id, confirmed_via) VALUES ('greenhouse','acme',$1,'import') RETURNING id`,
            [company],
          )
        ).rows[0]?.id ?? '';
    }),
  );
  afterAll(async () => {
    await app.close();
    await worker.close();
    await tdb.drop();
  });

  it('T-962 AC 4: a hidden role leaves the hider’s results only, and Undo brings it back', async () => {
    const role = await newRole('Qwx Glassblower');
    expect((await find(A, 'qwx glassblower')).results.map((r) => r.roleId)).toEqual([role]);
    expect(await set(A, role, 'hidden', true)).toEqual({ roleId: role, on: true });
    expect((await find(A, 'qwx glassblower')).results).toHaveLength(0);
    expect((await find(B, 'qwx glassblower')).results).toHaveLength(1);
    expect(await set(A, role, 'hidden', true)).toEqual({ roleId: role, on: true });
    await set(A, role, 'hidden', false);
    expect((await find(A, 'qwx glassblower')).results).toHaveLength(1);
  });

  it('lists saved roles newest first and never another person’s', async () => {
    const one = await newRole('Vrt Cooper');
    const two = await newRole('Vrt Potter');
    await set(A, one, 'saved', true);
    await set(A, two, 'saved', true);
    expect((await listed(A, 'saved')).roleIds).toEqual([two, one]);
    expect((await listed(B, 'saved')).roleIds).toEqual([]);
    expect((await listed(A, 'hidden')).roleIds).not.toContain(one);
  });

  it('a mark on a merged role lands on its survivor', async () => {
    const keep = await newRole('Mrg Tanner');
    const gone = await newRole('Mrg Tanner Two');
    await worker.withSystemTx({ scope: 'discovery', reason: 'test', trace: currentOrigin() }, (t) =>
      mergeRoles(t, {
        survivor: keep,
        losers: [gone],
        reason: 'test',
        traceId: currentOrigin().traceId,
      }),
    );
    const r = await set(A, gone, 'saved', true);
    expect(r.roleId).toBe(keep);
    expect((await listed(A, 'saved')).roleIds).toContain(keep);
    // A mark made before the merge goes when the person turns it off on the survivor.
    const before = await newRole('Mrg Tanner Three');
    await set(A, before, 'saved', true);
    await worker.withSystemTx({ scope: 'discovery', reason: 'test', trace: currentOrigin() }, (t) =>
      mergeRoles(t, {
        survivor: keep,
        losers: [before],
        reason: 'test',
        traceId: currentOrigin().traceId,
      }),
    );
    expect((await listed(A, 'saved')).roleIds.filter((id) => id === keep)).toHaveLength(1);
    await set(A, keep, 'saved', false);
    expect((await listed(A, 'saved')).roleIds).not.toContain(keep);
    const n = await app.withUserTx(A, async (tx) => {
      const res = await tx.execute<{ n: string }>(
        sql`SELECT count(*)::text AS n FROM user_role_marks WHERE role_id = ${before}`,
      );
      return Number(res.rows[0]?.n);
    });
    expect(n).toBe(0);
  });

  it('a role hidden before it merged away stays hidden in search on the survivor', async () => {
    const keep = await newRole('Zqp Lamplighter');
    const gone = await newRole('Zqp Lamplighter Two');
    await set(A, gone, 'hidden', true);
    await worker.withSystemTx({ scope: 'discovery', reason: 'test', trace: currentOrigin() }, (t) =>
      mergeRoles(t, {
        survivor: keep,
        losers: [gone],
        reason: 'test',
        traceId: currentOrigin().traceId,
      }),
    );
    expect((await listed(A, 'hidden')).roleIds).toContain(keep);
    expect((await find(A, 'zqp lamplighter')).results.map((r) => r.roleId)).not.toContain(keep);
    expect((await find(B, 'zqp lamplighter')).results.map((r) => r.roleId)).toContain(keep);
  });

  it('a hidden role stays hidden through two merges in a row', async () => {
    const top = await newRole('Zqc Glazier');
    const mid = await newRole('Zqc Glazier Two');
    const low = await newRole('Zqc Glazier Three');
    await set(A, low, 'hidden', true);
    const merge = (survivor: string, loser: string) =>
      worker.withSystemTx({ scope: 'discovery', reason: 'test', trace: currentOrigin() }, (t) =>
        mergeRoles(t, {
          survivor,
          losers: [loser],
          reason: 'test',
          traceId: currentOrigin().traceId,
        }),
      );
    await merge(mid, low);
    await merge(top, mid);
    expect((await listed(A, 'hidden')).roleIds).toContain(top);
    expect((await find(A, 'zqc glazier')).results.map((r) => r.roleId)).not.toContain(top);
    expect((await find(B, 'zqc glazier')).results.map((r) => r.roleId)).toContain(top);
  });

  it('the policy itself hides one person’s marks from another (no user filter in the query)', async () => {
    const role = await newRole('Rls Cutler');
    await set(A, role, 'saved', true);
    const seen = await app.withUserTx(B, async (tx) => {
      const res = await tx.execute<{ n: string }>(
        sql`SELECT count(*)::text AS n FROM user_role_marks WHERE role_id = ${role}`,
      );
      return Number(res.rows[0]?.n);
    });
    expect(seen).toBe(0);
  });

  it('a repeated press changes nothing and Undo with no mark says so', async () => {
    const role = await newRole('Rpt Weaver');
    const one = await app.withUserTx(A, (tx) => setRoleMark(tx, A, role, 'saved', true));
    const two = await app.withUserTx(A, (tx) => setRoleMark(tx, A, role, 'saved', true));
    expect([one.changed, two.changed]).toEqual([true, false]);
    await set(A, role, 'saved', false);
    const off = await app.withUserTx(A, (tx) => setRoleMark(tx, A, role, 'saved', false));
    expect(off.changed).toBe(false);
  });

  it('refuses a role that does not exist, and a mark past the limit', async () => {
    await expect(set(A, randomUUID(), 'hidden', true)).rejects.toMatchObject({ code: 'not_found' });
    const ids: string[] = [];
    for (let i = 0; i < ROLE_MARK_LIMIT; i++) {
      ids.push((await q(`INSERT INTO job_roles DEFAULT VALUES RETURNING id`)).rows[0]?.id ?? '');
    }
    await q(
      `INSERT INTO user_role_marks (user_id, role_id, kind) SELECT $1, unnest($2::uuid[]), 'hidden'`,
      [B, ids],
    );
    const extra = (await q(`INSERT INTO job_roles DEFAULT VALUES RETURNING id`)).rows[0]?.id ?? '';
    const err: unknown = await set(B, extra, 'hidden', true).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(AppError);
    expect((err as AppError).code).toBe('conflict');
    // A mark already there is never refused, and the other kind has its own count.
    expect(await set(B, ids[0] ?? '', 'hidden', true)).toMatchObject({ on: true });
    expect(await set(B, extra, 'saved', true)).toMatchObject({ on: true });
  });
});
