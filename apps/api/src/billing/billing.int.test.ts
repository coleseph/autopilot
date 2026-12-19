/**
 * T-508 part 1 against real Postgres 16: plan limits are enforced server-side from the
 * worker-written entitlements row (AC 2, TM-BIL-02), the app role cannot write its own plan, and
 * the card-fingerprint index admits one active subscription per card (S1, AB-06).
 * Skipped when DATABASE_URL is unset.
 */
import { randomUUID } from 'node:crypto';
import { entitlementsFor, FREE_ENTITLEMENTS } from '@autopilot/core';
import {
  cardActiveElsewhere,
  createDataAccess,
  saveBillingState,
  type DataAccess,
} from '@autopilot/db';
import {
  createTestDatabase,
  DATABASE_URL,
  TEST_TERMS_FLAGS,
  type TestDatabase,
} from '@autopilot/db/testing';
import { sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { testDeps } from '../../test/helpers';
import { buildApp } from '../app';
import type { Database } from '../deps';
import { createQueueService } from '../queue/service';
import { createBillingService } from './service';

const U = randomUUID();
const V = randomUUID();
const TRACE = 'a'.repeat(32);

/** The Postgres message under drizzle's "Failed query" wrapper. */
async function pgError(p: Promise<unknown>): Promise<string> {
  try {
    await p;
  } catch (e) {
    const cause = (e as { cause?: { message?: string; constraint?: string } }).cause;
    return `${cause?.message ?? String(e)} ${cause?.constraint ?? ''}`;
  }
  return 'no error';
}

describe.skipIf(DATABASE_URL === undefined)('T-508 plans and entitlements (real Postgres)', () => {
  let tdb: TestDatabase;
  let data: DataAccess;
  let app: FastifyInstance;
  const q = <T extends object = Record<string, unknown>>(text: string, args: unknown[] = []) =>
    tdb.pool.query<T>(text, args);
  const one = async (text: string, args: unknown[] = []) =>
    (await q<{ id: string }>(text, args)).rows[0]?.id ?? '';
  const call = (user: string, method: 'GET' | 'POST', url: string) =>
    app.inject({ method, url, headers: { 'x-test-user': user, 'x-csrf-token': 'csrf-1' } });

  const match = async (user: string, profileId: string) => {
    const tag = randomUUID().slice(0, 8);
    const companyId = await one('INSERT INTO companies (name) VALUES ($1) RETURNING id', [
      `Co ${tag}`,
    ]);
    const boardId = await one(
      "INSERT INTO company_boards (ats, slug) VALUES ('greenhouse', $1) RETURNING id",
      [`b-${tag}`],
    );
    const jobId = await one(
      `INSERT INTO jobs (title, company_id, board_id, posted_at, first_seen_at, last_seen_at,
                         terms_flags, enrich_status)
       VALUES ($1, $2, $3, now(), now(), now(), $4, 'done') RETURNING id`,
      [`Job ${tag}`, companyId, boardId, JSON.stringify(TEST_TERMS_FLAGS)],
    );
    return one(
      `INSERT INTO matches (user_id, profile_id, job_id, score, status, lane, lane_reasons, policy_version)
       VALUES ($1, $2, $3, 85, 'scored', 'one_tap', ARRAY['form_not_checked'], 'lane-v1') RETURNING id`,
      [user, profileId, jobId],
    );
  };

  const syncPro = (user: string, status = 'active') =>
    data.withSystemTx(
      { scope: 'billing_sync', userId: user, reason: 'test sync', traceId: TRACE },
      (tx) => {
        const now = new Date();
        const subs = [
          {
            stripeCustomerId: `cus_${user.slice(0, 8)}`,
            stripeSubscriptionId: `sub_${user.slice(0, 8)}`,
            status,
            priceLookupKey: 'autopilot_pro_monthly',
            periodEnd: new Date(now.getTime() + 30 * 86_400_000),
            blockedReason: null,
            cancelAtPeriodEnd: false,
          },
        ];
        return saveBillingState(tx, user, {
          subscriptions: subs,
          entitlements: entitlementsFor(subs, now),
          now,
        });
      },
    );

  beforeAll(async () => {
    tdb = await createTestDatabase();
    const url = new URL(DATABASE_URL ?? '');
    url.pathname = `/${tdb.name}`;
    data = createDataAccess({ connectionString: url.href, max: 6 });
    for (const [id, n] of [
      [U, 'u'],
      [V, 'v'],
    ] as const)
      await q('INSERT INTO users (id, workos_user_id, email) VALUES ($1, $2, $3)', [
        id,
        `w_${n}`,
        `${n}@x.test`,
      ]);
    const db: Database = {
      withUserTx: (u, fn) => data.withUserTx(u, (tx) => fn(tx)),
      ping: () => Promise.resolve(),
    };
    app = await buildApp(
      testDeps({
        db,
        queue: createQueueService(),
        billing: createBillingService(),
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

  it('AC 2: the free plan caps accepts server-side, and the synced paid plan lifts it', async () => {
    const view = (await call(U, 'GET', '/v1/billing')).json<{
      plan: string;
      subscription: unknown;
    }>();
    expect(view).toMatchObject({ plan: 'free', subscription: null });

    const p = await one(
      `INSERT INTO profiles (user_id, name, is_default, daily_cap, weekly_cap, fit_threshold)
       VALUES ($1, 'Main', false, 10, 50, 70) RETURNING id`,
      [U],
    );
    const ids = await Promise.all(Array.from({ length: 5 }, () => match(U, p)));
    const codes: number[] = [];
    for (const id of ids.slice(0, 4))
      codes.push((await call(U, 'POST', `/v1/queue/${id}/accept`)).statusCode);
    expect(codes).toEqual([200, 200, 200, 429]);
    const list = (await call(U, 'GET', `/v1/profiles/${p}/queue`)).json<{
      remaining: { day: number };
    }>();
    expect(list.remaining.day).toBe(0);

    expect((await syncPro(U)).previousPlan).toBe('free');
    const fourth = ids[3] ?? '';
    expect((await call(U, 'POST', `/v1/queue/${fourth}/accept`)).statusCode).toBe(200);
    const paid = (await call(U, 'GET', '/v1/billing')).json<{
      plan: string;
      entitlements: { dailyCap: number };
      subscription: { status: string; cancelAtPeriodEnd: boolean } | null;
    }>();
    expect(paid).toMatchObject({
      plan: 'pro',
      entitlements: { dailyCap: 25 },
      subscription: { status: 'active', cancelAtPeriodEnd: false },
    });

    // A later sync that finds the subscription canceled drops back to free at once.
    expect((await syncPro(U, 'canceled')).previousPlan).toBe('pro');
    const after = (await call(U, 'GET', '/v1/billing')).json<{ plan: string }>();
    expect(after.plan).toBe('free');
    const fifth = ids[4] ?? '';
    expect((await call(U, 'POST', `/v1/queue/${fifth}/accept`)).statusCode).toBe(429);
  });

  it('TM-BIL-02: the app role cannot write entitlements or subscriptions', async () => {
    const attempts = [
      sql`INSERT INTO entitlements (user_id, plan_key, catalog_version, daily_cap, weekly_cap,
            voice_minutes_month, agent_drafts_week, source)
          VALUES (${V}, 'pro', 1, 25, 100, 300, 20, 'stripe')`,
      sql`UPDATE entitlements SET plan_key = 'pro' WHERE user_id = ${V}`,
      sql`INSERT INTO subscriptions (user_id, status) VALUES (${V}, 'active')`,
      sql`UPDATE subscriptions SET stripe_status = 'active' WHERE user_id = ${V}`,
      sql`SELECT * FROM billing_customers`,
      sql`SELECT * FROM payment_fingerprints`,
    ];
    for (const stmt of attempts)
      expect(await pgError(data.withUserTx(V, (tx) => tx.execute(stmt)))).toMatch(
        /permission denied/,
      );
    expect(
      await data.withUserTx(V, (tx) => tx.execute(sql`SELECT 1 FROM entitlements`)),
    ).toBeDefined();
    expect(FREE_ENTITLEMENTS.planKey).toBe('free');
  });

  it('S1: one active subscription per card fingerprint, across users', async () => {
    const hmac = Buffer.from('f'.repeat(64), 'hex');
    const put = (user: string, sub: string) =>
      data.withSystemTx(
        { scope: 'billing_sync', userId: user, reason: 'test fingerprint', traceId: TRACE },
        (tx) =>
          tx.execute(sql`
            INSERT INTO payment_fingerprints (user_id, stripe_subscription_id, fingerprint_hmac, active)
            VALUES (${user}, ${sub}, ${hmac}, true)`),
      );
    await put(U, 'sub_fp_u');
    expect(await pgError(put(V, 'sub_fp_v'))).toMatch(/payment_fingerprints_active_key/);
    // Another user's session sees no foreign rows; it gets only a yes/no from the definer function.
    const asV = <T>(fn: Parameters<DataAccess['withSystemTx']>[1]) =>
      data.withSystemTx(
        { scope: 'billing_sync', userId: V, reason: 'test fingerprint', traceId: TRACE },
        fn,
      ) as Promise<T>;
    const seen = await asV<{ rows: unknown[] }>((tx) =>
      tx.execute(sql`SELECT user_id FROM payment_fingerprints WHERE fingerprint_hmac = ${hmac}`),
    );
    expect(seen.rows).toEqual([]);
    expect(await asV<boolean>((tx) => cardActiveElsewhere(tx, hmac, V))).toBe(true);
    expect(
      await asV<boolean>((tx) => cardActiveElsewhere(tx, Buffer.from('e'.repeat(64), 'hex'), V)),
    ).toBe(false);
    const changed = await asV<{ rowCount: number | null }>((tx) =>
      tx.execute(sql`UPDATE payment_fingerprints SET active = false WHERE user_id = ${U}`),
    );
    expect(changed.rowCount).toBe(0);
  });

  it('a billing_sync session reads only its own customer row; lookups go through the definer function', async () => {
    await q('INSERT INTO billing_customers (user_id, stripe_customer_id) VALUES ($1, $2)', [
      U,
      'cus_T508U',
    ]);
    const own = await data.withSystemTx(
      { scope: 'billing_sync', userId: V, reason: 'test customer', traceId: TRACE },
      (tx) => tx.execute(sql`SELECT user_id FROM billing_customers`),
    );
    expect(own.rows).toEqual([]);
    const lookup = (customer: string) =>
      data.withSystemTx(
        { scope: 'billing_customer_lookup', reason: 'test lookup', traceId: TRACE },
        async (tx) => {
          const direct = await tx.execute(sql`SELECT user_id FROM billing_customers`);
          expect(direct.rows).toEqual([]);
          const r = await tx.execute<{ id: string | null }>(
            sql`SELECT app_billing_customer_user(${customer}) AS id`,
          );
          return r.rows[0]?.id ?? null;
        },
      );
    expect(await lookup('cus_T508U')).toBe(U);
    expect(await lookup('cus_none')).toBeNull();
    // The app role cannot call either function.
    expect(
      await pgError(
        data.withUserTx(V, (tx) => tx.execute(sql`SELECT app_billing_customer_user('cus_T508U')`)),
      ),
    ).toMatch(/permission denied/);
  });
});
