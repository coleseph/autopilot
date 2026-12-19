/**
 * T-311 ranked queue against real Postgres 16: strength order and holds, caps that concurrent
 * accepts cannot exceed (AC 1, AB-01 S1), the per-user hard ceiling across profiles, the company
 * cooldown and per-board limit (S2), skips that survive rescoring, isolation, and the list p95
 * (AC 2). Skipped when DATABASE_URL is unset.
 */
import { randomUUID } from 'node:crypto';
import { freeEntitlements, PLAN_CATALOG } from '@autopilot/core';
import { createDataAccess, writeEntitlements, type DataAccess } from '@autopilot/db';
import {
  createTestDatabase,
  DATABASE_URL,
  TEST_TERMS_FLAGS,
  type TestDatabase,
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
const D = randomUUID();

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

  /** What the billing sync does: write the user's entitlements row under the billing_sync scope. */
  const setPlan = (user: string, plan: 'free' | 'pro') =>
    data.withSystemTx(
      { scope: 'billing_sync', userId: user, reason: 'test plan change', traceId: 't-plan' },
      (tx) =>
        writeEntitlements(
          tx,
          user,
          plan === 'free'
            ? freeEntitlements()
            : {
                ...PLAN_CATALOG.plans.pro,
                planKey: 'pro',
                catalogVersion: PLAN_CATALOG.version,
                source: 'stripe',
              },
        ),
    );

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
    one("INSERT INTO company_boards (ats, slug) VALUES ('greenhouse', $1) RETURNING id", [slug]);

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
    data = createDataAccess({ connectionString: url.href, max: 12 });
    for (const [id, n] of [
      [A, 'a'],
      [B, 'b'],
      [C, 'c'],
      [D, 'd'],
    ] as const)
      await q('INSERT INTO users (id, workos_user_id, email) VALUES ($1, $2, $3)', [
        id,
        `w_${n}`,
        `${n}@x.test`,
      ]);
    // The cap tests below need the paid plan's ceilings; user D stays on the free default (no row).
    for (const id of [A, B, C]) await setPlan(id, 'pro');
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

  it('T-508 AC 2: entitlements bound the caps server-side, and a plan change takes effect at the next accept', async () => {
    const p = await profile(D, 'Free', 10);
    const ids = await Promise.all(Array.from({ length: 5 }, () => match(D, p)));
    const codes: number[] = [];
    for (const id of ids.slice(0, 4))
      codes.push((await call(D, 'POST', `/v1/queue/${id}/accept`)).statusCode);
    // No entitlements row means the free plan: 3 a day, whatever the profile says.
    expect(codes).toEqual([200, 200, 200, 429]);
    expect((await call(D, 'GET', `/v1/profiles/${p}/queue`)).json<ListOut>().remaining.day).toBe(0);
    // The billing sync moves the user to pro; the next accept sees the higher ceiling.
    await setPlan(D, 'pro');
    expect((await call(D, 'POST', `/v1/queue/${ids[3] ?? ''}/accept`)).statusCode).toBe(200);
    // And back down: new accepts see the lower ceiling at once.
    await setPlan(D, 'free');
    expect((await call(D, 'POST', `/v1/queue/${ids[4] ?? ''}/accept`)).statusCode).toBe(429);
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
});
