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
  saveBillingState,
  type DataAccess,
  type DataAccessHandle,
} from '@autopilot/db';
import {
  createTestDatabase,
  DATABASE_URL,
  TEST_TERMS_FLAGS,
  type TestDatabase,
  loginDataAccess,
} from '@autopilot/db/testing';
import { sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { testDeps } from '../../test/helpers';
import { buildApp } from '../app';
import type { Database } from '../deps';
import { createQueueService } from '../queue/service';
import { signPayload } from '@autopilot/billing';
import { createBillingService } from './service';
import { createStripeWebhook } from './webhook';

import { testTraceOrigin } from '@autopilot/contracts/testing';
const U = randomUUID();
const V = randomUUID();
const SECRET = 'whsec_test_t508';
const logs: Record<string, unknown>[] = [];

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
  // Plan, subscription and card state are written by the workers (TM-BIL-02), never the API login.
  let worker: DataAccessHandle;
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
      "INSERT INTO company_boards (ats, slug, confirmed_via) VALUES ('greenhouse', $1, 'import') RETURNING id",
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
    worker.withSystemTx(
      { scope: 'billing_sync', userId: user, reason: 'test sync', trace: testTraceOrigin() },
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
    data = await loginDataAccess(tdb, 'app', { max: 6 });
    worker = await loginDataAccess(tdb, 'worker');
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
        billing: createBillingService({
          webhook: createStripeWebhook({
            data,
            secrets: [SECRET],
            livemode: false,
            logger: {
              info: (o) => logs.push(o),
              warn: (o) => logs.push(o),
              error: (o) => logs.push(o),
            },
          }),
        }),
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
    await worker.close();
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
      worker.withSystemTx(
        {
          scope: 'billing_sync',
          userId: user,
          reason: 'test fingerprint',
          trace: testTraceOrigin(),
        },
        (tx) =>
          tx.execute(sql`
            INSERT INTO payment_fingerprints (user_id, stripe_subscription_id, fingerprint_hmac, active)
            VALUES (${user}, ${sub}, ${hmac}, true)`),
      );
    await put(U, 'sub_fp_u');
    expect(await pgError(put(V, 'sub_fp_v'))).toMatch(/payment_fingerprints_active_key/);
    // Another user's session sees no foreign rows; it gets only a yes/no from the definer function.
    const asV = <T>(fn: Parameters<DataAccess['withSystemTx']>[1]) =>
      worker.withSystemTx(
        { scope: 'billing_sync', userId: V, reason: 'test fingerprint', trace: testTraceOrigin() },
        fn,
      ) as Promise<T>;
    const seen = await asV<{ rows: unknown[] }>((tx) =>
      tx.execute(sql`SELECT user_id FROM payment_fingerprints WHERE fingerprint_hmac = ${hmac}`),
    );
    expect(seen.rows).toEqual([]);
    expect(await asV<boolean>((tx) => cardActiveElsewhere(tx, [hmac], V))).toBe(true);
    expect(
      await asV<boolean>((tx) => cardActiveElsewhere(tx, [Buffer.from('e'.repeat(64), 'hex')], V)),
    ).toBe(false);
    const changed = await asV<{ rowCount: number | null }>((tx) =>
      tx.execute(sql`UPDATE payment_fingerprints SET active = false WHERE user_id = ${U}`),
    );
    expect(changed.rowCount).toBe(0);
  });

  describe('Stripe webhook (AC 1, TM-BIL-01)', () => {
    const post = (payload: object, o: { secret?: string; t?: number; raw?: Buffer } = {}) => {
      const raw = o.raw ?? Buffer.from(JSON.stringify(payload));
      const t = o.t ?? Math.floor(Date.now() / 1000);
      return app.inject({
        method: 'POST',
        url: '/v1/webhooks/stripe',
        headers: {
          'content-type': 'application/json',
          'stripe-signature': `t=${String(t)},v1=${signPayload(o.secret ?? SECRET, t, raw)}`,
        },
        payload: raw,
      });
    };
    const event = (id: string, customer: string, extra: Record<string, unknown> = {}) => ({
      id,
      type: 'customer.subscription.updated',
      created: Math.floor(Date.now() / 1000),
      livemode: false,
      data: { object: { id: 'sub_X', object: 'subscription', customer } },
      ...extra,
    });
    const count = async (text: string, args: unknown[]) =>
      (await q<{ n: number }>(text, args)).rows[0]?.n ?? -1;
    const outboxFor = (user: string) =>
      count("SELECT count(*)::int AS n FROM outbox WHERE user_id = $1 AND topic = 'billing.sync'", [
        user,
      ]);

    beforeAll(async () => {
      await q('INSERT INTO billing_customers (user_id, stripe_customer_id) VALUES ($1, $2)', [
        V,
        'cus_T508V',
      ]);
    });

    it('a replayed event is stored and queued once; 5 parallel posts all answer 200', async () => {
      const e = event('evt_T508replay', 'cus_T508V');
      const raw = Buffer.from(JSON.stringify(e));
      const res = await Promise.all(Array.from({ length: 5 }, () => post(e, { raw })));
      expect(res.map((r) => r.statusCode)).toEqual([200, 200, 200, 200, 200]);
      expect(res[0]?.json()).toEqual({ received: true });
      expect(
        await count(
          'SELECT count(*)::int AS n FROM stripe_webhook_events WHERE stripe_event_id = $1',
          [e.id],
        ),
      ).toBe(1);
      expect(await outboxFor(V)).toBe(1);
      const row = (
        await q<{ payload: { stripeEventId: string; userId: string }; idempotency_key: string }>(
          "SELECT payload, idempotency_key FROM outbox WHERE topic = 'billing.sync' AND user_id = $1",
          [V],
        )
      ).rows[0];
      expect(row).toMatchObject({
        idempotency_key: `stripe:${e.id}`,
        payload: { userId: V, stripeEventId: e.id },
      });
    });

    it('a later event for the same customer queues its own sync (never collapsed)', async () => {
      const before = await outboxFor(V);
      expect((await post(event('evt_T508laterA', 'cus_T508V'))).statusCode).toBe(200);
      expect((await post(event('evt_T508laterB', 'cus_T508V'))).statusCode).toBe(200);
      expect(await outboxFor(V)).toBe(before + 2);
    });

    it('refuses a bad signature, a stale timestamp and a forged body, storing nothing', async () => {
      const e = event('evt_T508forged', 'cus_T508V');
      expect((await post(e, { secret: 'whsec_attacker' })).statusCode).toBe(400);
      expect((await post(e, { t: Math.floor(Date.now() / 1000) - 3600 })).statusCode).toBe(400);
      const signed = Buffer.from(JSON.stringify(e));
      const t = Math.floor(Date.now() / 1000);
      const tampered = await app.inject({
        method: 'POST',
        url: '/v1/webhooks/stripe',
        headers: {
          'content-type': 'application/json',
          'stripe-signature': `t=${String(t)},v1=${signPayload(SECRET, t, signed)}`,
        },
        payload: Buffer.from(JSON.stringify({ ...e, type: 'invoice.paid' })),
      });
      expect(tampered.statusCode).toBe(400);
      const unsigned = await app.inject({
        method: 'POST',
        url: '/v1/webhooks/stripe',
        headers: { 'content-type': 'application/json' },
        payload: signed,
      });
      expect(unsigned.statusCode).toBe(400);
      expect(
        await count(
          'SELECT count(*)::int AS n FROM stripe_webhook_events WHERE stripe_event_id = $1',
          [e.id],
        ),
      ).toBe(0);
      expect(logs.some((l) => l.reason === 'no_matching_signature')).toBe(true);
    });

    it('stores unknown customers and non-sync types without queueing; ignores the wrong mode', async () => {
      const before = await outboxFor(V);
      expect((await post(event('evt_T508unknown', 'cus_Nobody'))).statusCode).toBe(200);
      expect(
        (await post(event('evt_T508other', 'cus_T508V', { type: 'charge.succeeded' }))).statusCode,
      ).toBe(200);
      expect((await post(event('evt_T508live', 'cus_T508V', { livemode: true }))).statusCode).toBe(
        200,
      );
      expect(await outboxFor(V)).toBe(before);
      const stored = (
        await q<{ stripe_event_id: string }>(
          "SELECT stripe_event_id FROM stripe_webhook_events WHERE stripe_event_id IN ('evt_T508unknown', 'evt_T508other', 'evt_T508live') ORDER BY 1",
        )
      ).rows.map((r) => r.stripe_event_id);
      expect(stored).toEqual(['evt_T508other', 'evt_T508unknown']);
    });

    it('other routes still parse JSON (the raw parser is scoped to the webhook)', async () => {
      const res = await app.inject({
        method: 'POST',
        url: '/v1/queue/00000000-0000-7000-8000-000000000000/skip',
        headers: { 'x-test-user': U, 'x-csrf-token': 'csrf-1', 'content-type': 'application/json' },
        payload: { reason: 'not_interested' },
      });
      expect(res.statusCode).toBe(404);
    });
  });

  it('a billing_sync session reads only its own customer row; lookups go through the definer function', async () => {
    await q('INSERT INTO billing_customers (user_id, stripe_customer_id) VALUES ($1, $2)', [
      U,
      'cus_T508U',
    ]);
    const own = await data.withSystemTx(
      { scope: 'billing_sync', userId: V, reason: 'test customer', trace: testTraceOrigin() },
      (tx) => tx.execute<{ user_id: string }>(sql`SELECT user_id FROM billing_customers`),
    );
    expect(own.rows.every((r) => r.user_id === V)).toBe(true);
    expect(own.rows.map((r) => r.user_id)).not.toContain(U);
    const lookup = (customer: string) =>
      data.withSystemTx(
        { scope: 'billing_customer_lookup', reason: 'test lookup', trace: testTraceOrigin() },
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
