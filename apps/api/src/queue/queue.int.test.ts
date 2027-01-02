/**
 * T-311 ranked queue against real Postgres 16: strength order and holds, caps that concurrent
 * accepts cannot exceed (AC 1, AB-01 S1), the per-user hard ceiling across profiles, the company
 * cooldown and per-board limit (S2), skips that survive rescoring, isolation, and the list p95
 * (AC 2). Skipped when DATABASE_URL is unset.
 */
import { randomUUID } from 'node:crypto';
import { type DataAccess } from '@autopilot/db';
import {
  createTestDatabase,
  DATABASE_URL,
  TEST_TERMS_FLAGS,
  type TestDatabase,
  loginDataAccess,
} from '@autopilot/db/testing';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { testDeps } from '../../test/helpers';
import { buildApp } from '../app';
import type { Database } from '../deps';
import { createQueueService } from './service';

const A = randomUUID();
const B = randomUUID();
const C = randomUUID();

interface ListOut {
  items: { matchId: string; jobId: string; lane: string; strength: { score: number } }[];
  remaining: { day: number; week: number };
  held: { matchId: string; reason: string }[];
}

describe.skipIf(DATABASE_URL === undefined)('T-311 ranked queue (real Postgres)', () => {
  let tdb: TestDatabase;
  let data: DataAccess;
  let app: FastifyInstance;
  const q = <T extends object = Record<string, unknown>>(text: string, args: unknown[] = []) =>
    tdb.pool.query<T>(text, args);
  const one = async (text: string, args: unknown[] = []) =>
    (await q<{ id: string }>(text, args)).rows[0]?.id ?? '';

  const call = (user: string, method: 'GET' | 'POST', url: string, body?: object) =>
    app.inject({
      method,
      url,
      headers: { 'x-test-user': user, 'x-csrf-token': 'csrf-1' },
      ...(body ? { payload: body } : {}),
    });

  const profile = (user: string, name: string, dailyCap: number) =>
    one(
      `INSERT INTO profiles (user_id, name, is_default, daily_cap, weekly_cap, fit_threshold)
       VALUES ($1, $2, false, $3, 100, 70) RETURNING id`,
      [user, name, dailyCap],
    );
  const company = (name: string) =>
    one('INSERT INTO companies (name) VALUES ($1) RETURNING id', [name]);
  const board = (slug: string) =>
    one(
      "INSERT INTO company_boards (ats, slug, confirmed_via) VALUES ('greenhouse', $1, 'import') RETURNING id",
      [slug],
    );

  /** A scored match on a fresh job; distinct company and board unless given. */
  const match = async (
    user: string,
    profileId: string,
    o: { fit?: number; companyId?: string; boardId?: string | null; ageDays?: number } = {},
  ) => {
    const tag = randomUUID().slice(0, 8);
    const companyId = o.companyId ?? (await company(`Co ${tag}`));
    const boardId = o.boardId === undefined ? await board(`b-${tag}`) : o.boardId;
    const posted = new Date(Date.now() - (o.ageDays ?? 1) * 86_400_000);
    const jobId = await one(
      `INSERT INTO jobs (title, company_id, board_id, posted_at, first_seen_at, last_seen_at,
                         terms_flags, enrich_status)
       VALUES ($1, $2, $3, $4, $4, $4, $5, 'done') RETURNING id`,
      [`Job ${tag}`, companyId, boardId, posted, JSON.stringify(TEST_TERMS_FLAGS)],
    );
    return one(
      `INSERT INTO matches (user_id, profile_id, job_id, score, status, lane, lane_reasons, policy_version)
       VALUES ($1, $2, $3, $4, 'scored', 'one_tap', ARRAY['form_not_checked'], 'lane-v1') RETURNING id`,
      [user, profileId, jobId, o.fit ?? 85],
    );
  };

  beforeAll(async () => {
    tdb = await createTestDatabase();
    const url = new URL(DATABASE_URL ?? '');
    url.pathname = `/${tdb.name}`;
    data = await loginDataAccess(tdb, 'app', { max: 12 });
    for (const [id, n] of [
      [A, 'a'],
      [B, 'b'],
      [C, 'c'],
    ] as const)
      await q('INSERT INTO users (id, workos_user_id, email) VALUES ($1, $2, $3)', [
        id,
        `w_${n}`,
        `${n}@x.test`,
      ]);
    // These users are on the paid plan (T-508), so profile caps and hard ceilings bind; the plan
    // limit itself is tested in billing.int.test.ts.
    for (const id of [A, B, C])
      await q(
        `INSERT INTO entitlements (user_id, plan_key, catalog_version, daily_cap, weekly_cap,
                                   voice_minutes_month, agent_drafts_week, stripe_subscription_id, source)
         VALUES ($1, 'pro', 1, 25, 100, 300, 20, $2, 'stripe')`,
        [id, `sub_test_${id}`],
      );
    const db: Database = {
      withUserTx: (u, fn) => data.withUserTx(u, (tx) => fn(tx)),
      ping: () => Promise.resolve(),
    };
    app = await buildApp(
      testDeps({
        db,
        queue: createQueueService(),
        principals: {
          resolve: (h) =>
            Promise.resolve(
              typeof h['x-test-user'] === 'string'
                ? {
                    userId: h['x-test-user'],
                    audience: 'web' as const,
                    csrfToken: 'csrf-1',
                    authTime: Math.floor(Date.now() / 1000),
                  }
                : null,
            ),
        },
      }),
    );
  }, 60_000);
  afterAll(async () => {
    await app.close();
    await data.close();
    await tdb.drop();
  });

  it('lists by strength with holds, and only the owner can see it', async () => {
    const p = await profile(A, 'Rank', 10);
    const fresh = await match(A, p, { fit: 85, ageDays: 1 });
    const stale = await match(A, p, { fit: 85, ageDays: 25 });
    const low = await match(A, p, { fit: 60 });
    const res = await call(A, 'GET', `/v1/profiles/${p}/queue`);
    expect(res.statusCode, res.body).toBe(200);
    const out = res.json<ListOut>();
    expect(out.items.map((i) => i.matchId)).toEqual([fresh, stale]);
    expect(out.held).toEqual([{ matchId: low, reason: 'below_threshold' }]);
    expect(out.remaining).toEqual({ day: 10, week: 100 });
    expect((await call(B, 'GET', `/v1/profiles/${p}/queue`)).statusCode).toBe(404);
    expect((await call(B, 'POST', `/v1/queue/${fresh}/accept`)).statusCode).toBe(404);
  });

  it('T-312: carries age, ghost risk and the posting’s own requirements', async () => {
    const p = await profile(A, 'Extras', 10);
    const m = await match(A, p, { fit: 90, ageDays: 4 });
    const job = await one('SELECT job_id AS id FROM matches WHERE id = $1', [m]);
    await tdb.pool.query(
      "UPDATE jobs SET ghost_score = 0.75, ghost_reasons = ARRAY['age_90d'] WHERE id = $1",
      [job],
    );
    await tdb.pool.query(
      "INSERT INTO job_knockouts (job_id, kind, detail) VALUES ($1, 'clearance', 'Active TS'), ($1, 'no_sponsorship', NULL)",
      [job],
    );
    const res = await call(A, 'GET', `/v1/profiles/${p}/queue`);
    const item = res.json<ListOut>().items.find((i) => i.matchId === m);
    expect(item).toMatchObject({
      ageDays: 4,
      ghostScore: 0.75,
      ghostReasons: ['age_90d'],
      companyConfirmed: true,
      knockouts: [
        { kind: 'clearance', detail: 'Active TS' },
        { kind: 'no_sponsorship', detail: null },
      ],
    });
  });

  it('AC 1: concurrent accepts never exceed the profile cap', async () => {
    const p = await profile(A, 'Concurrent', 3);
    const ids = await Promise.all(Array.from({ length: 10 }, () => match(A, p)));
    const results = await Promise.all(ids.map((id) => call(A, 'POST', `/v1/queue/${id}/accept`)));
    const codes = results.map((r) => r.statusCode).sort();
    expect(codes.filter((c) => c === 200)).toHaveLength(3);
    expect(codes.filter((c) => c === 429)).toHaveLength(7);
    const n = await q<{ n: number }>(
      'SELECT count(*)::int AS n FROM applications WHERE profile_id = $1',
      [p],
    );
    expect(n.rows[0]?.n).toBe(3);
    // Accepted applications went through the state machine to queued, with the draft enqueued.
    const states = await q<{ state: string }>(
      'SELECT DISTINCT state FROM applications WHERE profile_id = $1',
      [p],
    );
    expect(states.rows).toEqual([{ state: 'queued' }]);
  });

  it('S1: the per-user hard ceiling holds across profiles, concurrently', async () => {
    const used = (
      await q<{ n: number }>('SELECT count(*)::int AS n FROM applications WHERE user_id = $1', [A])
    ).rows[0]?.n;
    const p1 = await profile(A, 'Wide 1', 25);
    const p2 = await profile(A, 'Wide 2', 25);
    const ids = [
      ...(await Promise.all(Array.from({ length: 15 }, () => match(A, p1)))),
      ...(await Promise.all(Array.from({ length: 15 }, () => match(A, p2)))),
    ];
    const results = await Promise.all(ids.map((id) => call(A, 'POST', `/v1/queue/${id}/accept`)));
    const ok = results.filter((r) => r.statusCode === 200).length;
    expect(ok).toBe(25 - (used ?? 0));
    const total = (
      await q<{ n: number }>(
        "SELECT count(*)::int AS n FROM applications WHERE user_id = $1 AND state = 'queued'",
        [A],
      )
    ).rows[0]?.n;
    expect(total).toBe(25);
  });

  it('S2: same company once per 7 days, and a per-board daily limit, for another user', async () => {
    const p = await profile(B, 'Rules', 10);
    const acme = await company('Acme T311');
    const first = await match(B, p, { companyId: acme });
    const second = await match(B, p, { companyId: acme });
    expect((await call(B, 'POST', `/v1/queue/${first}/accept`)).statusCode).toBe(200);
    const again = await call(B, 'POST', `/v1/queue/${second}/accept`);
    expect(again.statusCode, again.body).toBe(409);
    // Listed again, the other Acme job is held for the cooldown.
    const list = (await call(B, 'GET', `/v1/profiles/${p}/queue`)).json<ListOut>();
    expect(list.held).toContainEqual({ matchId: second, reason: 'company_cooldown' });

    const shared = await board('t311-shared');
    const onBoard = [
      await match(B, p, { boardId: shared }),
      await match(B, p, { boardId: shared }),
      await match(B, p, { boardId: shared }),
    ];
    const codes: number[] = [];
    for (const id of onBoard)
      codes.push((await call(B, 'POST', `/v1/queue/${id}/accept`)).statusCode);
    expect(codes).toEqual([200, 200, 429]);
  });

  it('refuses an archived profile, a second profile on the same job, and never reserves Auto', async () => {
    const p1 = await profile(C, 'One', 10);
    const p2 = await profile(C, 'Two', 10);
    const first = await match(C, p1);
    const jobId = await one('SELECT job_id AS id FROM matches WHERE id = $1', [first]);
    const twin = await one(
      `INSERT INTO matches (user_id, profile_id, job_id, score, status, lane, lane_reasons, policy_version)
       VALUES ($1, $2, $3, 90, 'scored', 'one_tap', ARRAY['form_not_checked'], 'lane-v1') RETURNING id`,
      [C, p2, jobId],
    );
    const [a, b] = await Promise.all([
      call(C, 'POST', `/v1/queue/${first}/accept`),
      call(C, 'POST', `/v1/queue/${twin}/accept`),
    ]);
    expect([a.statusCode, b.statusCode].sort()).toEqual([200, 409]);
    const perJob = (
      await q<{ n: number }>(
        'SELECT count(*)::int AS n FROM applications WHERE user_id = $1 AND job_id = $2',
        [C, jobId],
      )
    ).rows[0]?.n;
    expect(perJob).toBe(1);

    const p3 = await profile(C, 'Old', 10);
    const onArchived = await match(C, p3);
    await q('UPDATE profiles SET archived_at = now(), is_default = false WHERE id = $1', [p3]);
    const archived = await call(C, 'POST', `/v1/queue/${onArchived}/accept`);
    expect(archived.statusCode, archived.body).toBe(409);

    const stored = await match(C, p2);
    await q("UPDATE matches SET lane = 'auto' WHERE id = $1", [stored]);
    const res = await call(C, 'POST', `/v1/queue/${stored}/accept`);
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json<{ lane: string }>().lane).toBe('one_tap');
  });

  it('accept is idempotent; a skip leaves the queue and survives rescoring', async () => {
    const p = await profile(B, 'Skip', 10);
    const m = await match(B, p);
    const a1 = await call(B, 'POST', `/v1/queue/${m}/accept`);
    const a2 = await call(B, 'POST', `/v1/queue/${m}/accept`);
    expect(a1.json<{ created: boolean }>().created).toBe(true);
    expect(a2.json()).toMatchObject({
      applicationId: a1.json<{ applicationId: string }>().applicationId,
      created: false,
    });

    const s = await match(B, p);
    const bad = await call(B, 'POST', `/v1/queue/${s}/skip`, { reason: 'because' });
    expect(bad.statusCode).toBe(400);
    expect(
      (await call(B, 'POST', `/v1/queue/${s}/skip`, { reason: 'wrong_level' })).statusCode,
    ).toBe(200);
    // The matcher rescoring the job must not bring it back.
    await data.withUserTx(B, async (tx) => {
      const { saveMatches } = await import('@autopilot/db');
      const job = (await q<{ job_id: string }>('SELECT job_id FROM matches WHERE id = $1', [s]))
        .rows[0]?.job_id;
      await saveMatches(
        tx,
        B,
        p,
        [
          {
            jobId: job ?? '',
            result: {
              status: 'scored',
              score: 90,
              raw: 0.9,
              components: {} as never,
              knockouts: [],
              unknowns: [],
              explanation: 'x',
              weightsVersion: 'fit-w1',
            },
            lane: { lane: 'one_tap', reasons: [], policyVersion: 'lane-v1' },
          },
        ],
        [],
      );
    });
    const row = await q<{ status: string; skip_reason: string }>(
      'SELECT status, skip_reason FROM matches WHERE id = $1',
      [s],
    );
    expect(row.rows[0]).toEqual({ status: 'skipped', skip_reason: 'wrong_level' });
    const list = (await call(B, 'GET', `/v1/profiles/${p}/queue`)).json<ListOut>();
    expect(list.items.map((i) => i.matchId)).not.toContain(s);
  });

  it('AC 2: listing a 300-job queue has p95 under 300 ms', async () => {
    const u = randomUUID();
    await q('INSERT INTO users (id, workos_user_id, email) VALUES ($1, $2, $3)', [
      u,
      `w_${u}`,
      `${u}@x.test`,
    ]);
    const p = await profile(u, 'Big', 10);
    for (let i = 0; i < 300; i++) await match(u, p, { fit: 70 + (i % 30), boardId: null });
    const times: number[] = [];
    await call(u, 'GET', `/v1/profiles/${p}/queue`); // warm
    for (let i = 0; i < 20; i++) {
      const t0 = performance.now();
      const r = await call(u, 'GET', `/v1/profiles/${p}/queue?limit=50`);
      times.push(performance.now() - t0);
      expect(r.statusCode).toBe(200);
    }
    times.sort((a, b) => a - b);
    expect(times[Math.ceil(0.95 * times.length) - 1]).toBeLessThan(300);
  }, 120_000);

  it('T-852 AC 1: the card carries the posting’s facts and the measured reason and gap', async () => {
    const p = await profile(A, 'Facts', 10);
    const m = await match(A, p);
    const job = await one('SELECT job_id AS id FROM matches WHERE id = $1', [m]);
    await q(
      `UPDATE jobs SET location = 'Austin, TX', remote_type = 'hybrid', comp_min = 100000,
                       comp_max = 120000, comp_currency = 'USD', comp_period = 'year',
                       canonical_url = 'https://jobs.example.test/1' WHERE id = $1`,
      [job],
    );
    await q('UPDATE matches SET components = $2 WHERE id = $1', [
      m,
      JSON.stringify({ compFit: { value: 0.2, note: 'below target' } }),
    ]);
    const res = await call(A, 'GET', `/v1/profiles/${p}/queue`);
    expect(res.json<{ items: object[] }>().items[0]).toMatchObject({
      location: 'Austin, TX',
      workStyle: 'hybrid',
      pay: { min: 100000, max: 120000, currency: 'USD', period: 'year' },
      workType: null,
      url: 'https://jobs.example.test/1',
      reason: null,
      gap: 'Pay: below target.',
      savedAt: null,
    });
    // A link that is not a web address is not offered.
    await q("UPDATE jobs SET canonical_url = 'javascript:alert(1)' WHERE id = $1", [job]);
    const again = await call(A, 'GET', `/v1/profiles/${p}/queue`);
    expect(again.json<{ items: { url: string | null }[] }>().items[0]?.url).toBeNull();
  });

  interface ShelfOut {
    items: { matchId: string; savedAt: string | null; skippedAt: string | null }[];
  }
  const shelf = async (user: string, p: string, kind: 'saved' | 'skipped') =>
    (await call(user, 'GET', `/v1/profiles/${p}/queue/shelf?kind=${kind}`)).json<ShelfOut>().items;

  it('T-852 AC 2: a saved job stays saved, through a rescore and a fit below the threshold', async () => {
    const p = await profile(A, 'Keep', 10);
    const m = await match(A, p);
    expect((await call(A, 'POST', `/v1/queue/${m}/save`, { saved: true })).statusCode).toBe(200);
    await q('UPDATE matches SET score = 10 WHERE id = $1', [m]);
    const kept = await shelf(A, p, 'saved');
    expect(kept.map((i) => i.matchId)).toEqual([m]);
    expect(kept[0]?.savedAt).not.toBeNull();
    expect((await call(B, 'GET', `/v1/profiles/${p}/queue/shelf?kind=saved`)).statusCode).toBe(404);
    expect((await call(B, 'POST', `/v1/queue/${m}/save`, { saved: false })).statusCode).toBe(404);
    expect((await call(A, 'POST', `/v1/queue/${m}/save`, { saved: false })).statusCode).toBe(200);
    expect(await shelf(A, p, 'saved')).toEqual([]);
  });

  it('T-852 AC 2: a skip can be undone for 30 days and no longer', async () => {
    const p = await profile(A, 'Undo', 10);
    const m = await match(A, p);
    const old = await match(A, p);
    for (const id of [m, old])
      await call(A, 'POST', `/v1/queue/${id}/skip`, { reason: 'not_interested' });
    await q("UPDATE matches SET skipped_at = now() - interval '31 days' WHERE id = $1", [old]);
    expect((await shelf(A, p, 'skipped')).map((i) => i.matchId)).toEqual([m]);
    expect((await call(B, 'POST', `/v1/queue/${m}/unskip`)).statusCode).toBe(404);
    expect((await call(A, 'POST', `/v1/queue/${old}/unskip`)).statusCode).toBe(409);
    expect((await call(A, 'POST', `/v1/queue/${m}/unskip`)).statusCode).toBe(200);
    // Saying it twice is fine.
    expect((await call(A, 'POST', `/v1/queue/${m}/unskip`)).statusCode).toBe(200);
    const list = await call(A, 'GET', `/v1/profiles/${p}/queue`);
    expect(list.json<ListOut>().items.map((i) => i.matchId)).toEqual([m]);
    expect(await shelf(A, p, 'skipped')).toEqual([]);
  });
  it('T-962 Apply from a search result takes the queue path and never makes a match', async () => {
    const p = await profile(C, 'apply', 5);
    const m = await match(C, p);
    const role = await one('INSERT INTO job_roles DEFAULT VALUES RETURNING id');
    const merged = await one('INSERT INTO job_roles DEFAULT VALUES RETURNING id');
    await q(
      'UPDATE jobs SET role_id = $1 WHERE id = (SELECT job_id FROM matches WHERE id = $2)',
      [merged, m],
    );
    await q('UPDATE job_roles SET open = false, merged_into = $1 WHERE id = $2', [role, merged]);
    const url = (profileId: string, roleId: string) =>
      `/v1/profiles/${profileId}/roles/${roleId}/apply`;
    // A role with no match for this profile: refused, and no match row appears.
    const other = await one('INSERT INTO job_roles DEFAULT VALUES RETURNING id');
    const before = (await q('SELECT count(*)::int AS n FROM matches')).rows[0];
    const refused = await call(C, 'POST', url(p, other));
    expect(refused.statusCode).toBe(409);
    expect(JSON.stringify(refused.json())).toContain('not_scored');
    expect((await q('SELECT count(*)::int AS n FROM matches')).rows[0]).toEqual(before);
    // Someone else's profile is not found.
    expect((await call(B, 'POST', url(p, role))).statusCode).toBe(404);
    // The match sits on a role merged into this one: the application is reserved from it.
    const ok = await call(C, 'POST', url(p, role));
    expect(ok.statusCode).toBe(200);
    expect(ok.json<{ created: boolean }>().created).toBe(true);
    const again = await call(C, 'POST', url(p, role));
    expect(again.json<{ created: boolean }>().created).toBe(false);
  });
  it('T-962 Apply from a search result skips a flagged or reported copy, as the queue does', async () => {
    const p = await profile(C, 'apply-safe', 5);
    const url = (roleId: string) => `/v1/profiles/${p}/roles/${roleId}/apply`;
    const copy = async (roleId: string, fit: number) => {
      const m = await match(C, p, { fit });
      await q(
        'UPDATE jobs SET role_id = $1 WHERE id = (SELECT job_id FROM matches WHERE id = $2)',
        [roleId, m],
      );
      return {
        m,
        job: await one('SELECT job_id AS id FROM matches WHERE id = $1', [m]),
      };
    };
    const flag = (job: string) =>
      q(
        `INSERT INTO posting_report_flags (job_id, report_count, auto_signals, auto_flagged_at, auto_content_hash)
         VALUES ($1, 0, ARRAY['payment_request'], now(), 'h')`,
        [job],
      );
    const newRole = () => one('INSERT INTO job_roles DEFAULT VALUES RETURNING id');
    const code = (res: { json: () => unknown }) => JSON.stringify(res.json());

    // Only a flagged copy: refused with its own code, not "not scored".
    const flagged = await newRole();
    const f = await copy(flagged, 90);
    await flag(f.job);
    const a = await call(C, 'POST', url(flagged));
    expect(a.statusCode).toBe(409);
    expect(code(a)).toContain('not_offered');
    expect(code(a)).not.toContain('not_scored');
    // A reviewer clears the flag: the copy can be applied to.
    await q('UPDATE posting_report_flags SET auto_cleared_at = now() WHERE job_id = $1', [f.job]);
    expect((await call(C, 'POST', url(flagged))).statusCode).toBe(200);

    // Only a copy this person reported: refused the same way.
    const reported = await newRole();
    const r = await copy(reported, 90);
    await q("INSERT INTO posting_reports (user_id, job_id, reason) VALUES ($1, $2, 'scam')", [
      C,
      r.job,
    ]);
    expect(code(await call(C, 'POST', url(reported)))).toContain('not_offered');

    // One flagged and one good copy: the good one is taken, even with the lower fit.
    const mixed = await newRole();
    const bad = await copy(mixed, 95);
    const good = await copy(mixed, 80);
    await flag(bad.job);
    const ok = await call(C, 'POST', url(mixed));
    expect(ok.statusCode).toBe(200);
    expect(
      (await q<{ id: string }>('SELECT match_id AS id FROM applications WHERE match_id = $1', [good.m]))
        .rows,
    ).toHaveLength(1);
    expect(
      (await q('SELECT 1 FROM applications WHERE match_id = $1', [bad.m])).rows,
    ).toHaveLength(0);

    // A closed copy with the higher fit is not taken over an open one.
    const withClosed = await newRole();
    const closed = await copy(withClosed, 99);
    const open = await copy(withClosed, 70);
    await q('UPDATE jobs SET closed_at = now() WHERE id = $1', [closed.job]);
    expect((await call(C, 'POST', url(withClosed))).statusCode).toBe(200);
    expect((await q('SELECT 1 FROM applications WHERE match_id = $1', [open.m])).rows).toHaveLength(1);
  });
});
