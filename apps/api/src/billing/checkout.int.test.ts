/**
 * T-508 part 3a against real Postgres 16 with FakeStripe: Checkout links one customer per user and
 * builds every URL from WEB_ORIGIN, a paid account gets 409, the portal needs step-up and a
 * customer, and a Stripe failure is a 503 that names nothing. Skipped when DATABASE_URL is unset.
 */
import { randomUUID } from 'node:crypto';
import { FakeStripe } from '@autopilot/billing/testing';
import { entitlementsFor } from '@autopilot/core';
import { saveBillingState, type DataAccess, type DataAccessHandle } from '@autopilot/db';
import {
  createTestDatabase,
  DATABASE_URL,
  type TestDatabase,
  loginDataAccess,
} from '@autopilot/db/testing';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it as vitestIt } from 'vitest';
import { testDeps } from '../../test/helpers';
import { buildApp } from '../app';
import type { Database } from '../deps';
import { createBillingService } from './service';

import { testTraceOrigin } from '@autopilot/contracts/testing';
import { originIt } from '@autopilot/observability/testing';

const it = originIt(vitestIt);
const ORIGIN = 'https://app.autopilot.test';
const T0 = new Date('2026-12-19T12:00:30Z');

describe.skipIf(DATABASE_URL === undefined)('T-508 checkout and portal (real Postgres)', () => {
  let tdb: TestDatabase;
  let data: DataAccess;
  // The workers write plans (TM-BIL-02); the API login cannot.
  let worker: DataAccessHandle;
  let app: FastifyInstance;
  const stripe = new FakeStripe();
  const logs: Record<string, unknown>[] = [];
  let clock = T0;

  const q = <T extends object = Record<string, unknown>>(text: string, args: unknown[] = []) =>
    tdb.pool.query<T>(text, args);
  const addUser = async () => {
    const id = randomUUID();
    await q('INSERT INTO users (id, workos_user_id, email) VALUES ($1, $2, $3)', [
      id,
      `w_${id.slice(0, 8)}`,
      `${id.slice(0, 8)}@x.test`,
    ]);
    return id;
  };
  const post = (user: string, url: string, opts: { body?: object; stepUp?: boolean } = {}) =>
    app.inject({
      method: 'POST',
      url,
      headers: {
        'x-test-user': user,
        'x-csrf-token': 'csrf-1',
        ...(opts.stepUp === true ? { 'x-test-stepup': '1' } : {}),
      },
      ...(opts.body === undefined ? {} : { payload: opts.body }),
    });
  const customers = async (user: string) =>
    (
      await q<{ stripe_customer_id: string }>(
        'SELECT stripe_customer_id FROM billing_customers WHERE user_id = $1',
        [user],
      )
    ).rows.map((r) => r.stripe_customer_id);

  beforeAll(async () => {
    tdb = await createTestDatabase();
    data = await loginDataAccess(tdb, 'app');
    worker = await loginDataAccess(tdb, 'worker');
    const db: Database = {
      withUserTx: (u, fn) => data.withUserTx(u, (tx) => fn(tx)),
      ping: () => Promise.resolve(),
    };
    app = await buildApp(
      testDeps({
        db,
        billing: createBillingService({
          checkout: {
            data,
            stripe,
            webOrigin: `${ORIGIN}/ignored/path`,
            logger: {
              info: (o) => logs.push(o),
              warn: (o) => logs.push(o),
              error: (o) => logs.push(o),
            },
            now: () => clock,
          },
        }),
        principals: {
          resolve: (h) => {
            const now = Math.floor(Date.now() / 1000);
            return Promise.resolve(
              typeof h['x-test-user'] === 'string'
                ? {
                    userId: h['x-test-user'],
                    audience: 'web' as const,
                    sid: 'sid-checkout',
                    csrfToken: 'csrf-1',
                    authTime: now,
                    ...(h['x-test-stepup'] === '1'
                      ? { stepUp: { method: 'passkey' as const, at: now } }
                      : {}),
                  }
                : null,
            );
          },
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

  it('creates and links one customer, and builds the session from WEB_ORIGIN only', async () => {
    const u = await addUser();
    const first = await post(u, '/v1/billing/checkout', { body: { product: 'pro_monthly' } });
    expect(first.statusCode).toBe(200);
    expect(first.json<{ url: string }>().url).toMatch(/^https:\/\/checkout\.stripe\.com\//);
    const second = await post(u, '/v1/billing/checkout', { body: { product: 'pro_monthly' } });
    expect(second.statusCode).toBe(200);

    const linked = await customers(u);
    expect(linked).toHaveLength(1);
    expect(stripe.customers.get(`autopilot:customer:${u}`)).toEqual({ id: linked[0], userId: u });
    const mine = stripe.checkouts.filter((c) => c.userId === u);
    expect(mine).toHaveLength(2);
    const minute = Math.floor(T0.getTime() / 60_000);
    expect(mine[0]).toEqual({
      customerId: linked[0],
      userId: u,
      priceLookupKey: 'autopilot_pro_monthly',
      successUrl: `${ORIGIN}/settings/billing?checkout=success`,
      cancelUrl: `${ORIGIN}/settings/billing?checkout=cancel`,
      idempotencyKey: `autopilot:checkout:${u}:${String(minute)}`,
    });
    // Same minute, same key: a double click gets the same session from Stripe.
    expect(mine[1]?.idempotencyKey).toBe(mine[0]?.idempotencyKey);
  });

  it('rejects an unknown product and any extra body field (400)', async () => {
    const u = await addUser();
    expect((await post(u, '/v1/billing/checkout', { body: { product: 'pro' } })).statusCode).toBe(
      400,
    );
    const extra = await post(u, '/v1/billing/checkout', {
      body: { product: 'pro_monthly', successUrl: 'https://evil.test' },
    });
    expect(extra.statusCode).toBe(400);
    expect(await customers(u)).toEqual([]);
  });

  it('refuses checkout for an account that already has a paid plan (409)', async () => {
    const u = await addUser();
    await worker.withSystemTx(
      { scope: 'billing_sync', userId: u, reason: 'test sync', trace: testTraceOrigin() },
      (tx) => {
        const subs = [
          {
            stripeCustomerId: 'cus_paid1',
            stripeSubscriptionId: 'sub_paid1',
            status: 'active',
            priceLookupKey: 'autopilot_pro_monthly',
            periodEnd: new Date(Date.now() + 86_400_000),
            blockedReason: null,
            cancelAtPeriodEnd: false,
          },
        ];
        return saveBillingState(tx, u, {
          subscriptions: subs,
          entitlements: entitlementsFor(subs, new Date()),
          now: new Date(),
        });
      },
    );
    const res = await post(u, '/v1/billing/checkout', { body: { product: 'pro_monthly' } });
    expect(res.statusCode).toBe(409);
    expect(stripe.checkouts.some((c) => c.userId === u)).toBe(false);
  });

  it('opens the portal only with step-up and a customer, and audits it', async () => {
    const u = await addUser();
    expect((await post(u, '/v1/billing/portal')).statusCode).toBe(403);
    expect((await post(u, '/v1/billing/portal', { stepUp: true })).statusCode).toBe(409);

    await post(u, '/v1/billing/checkout', { body: { product: 'pro_monthly' } });
    const res = await post(u, '/v1/billing/portal', { stepUp: true });
    expect(res.statusCode).toBe(200);
    expect(res.json<{ url: string }>().url).toMatch(/^https:\/\/billing\.stripe\.com\//);
    const [customerId] = await customers(u);
    expect(stripe.portals.at(-1)).toEqual({ customerId, returnUrl: `${ORIGIN}/settings/billing` });
    const audits = await q<{ n: number }>(
      "SELECT count(*)::int AS n FROM audit_events WHERE user_id = $1 AND action = 'billing.portal_opened'",
      [u],
    );
    expect(audits.rows[0]?.n).toBe(1);
  });

  it('answers 503 when Stripe fails, logging only the error kind', async () => {
    const u = await addUser();
    stripe.failWith = Object.assign(new Error(`No such customer: cus_secret for ${u}`), {
      type: 'StripeAPIError',
    });
    try {
      clock = new Date(T0.getTime() + 120_000);
      const res = await post(u, '/v1/billing/checkout', { body: { product: 'pro_monthly' } });
      expect(res.statusCode).toBe(503);
      expect(res.body).not.toContain('cus_');
      expect(await customers(u)).toEqual([]);
      const logged = JSON.stringify(logs);
      expect(logged).toContain('billing.stripe_failed');
      expect(logged).not.toContain('cus_secret');
      expect(logged).not.toContain(u);
    } finally {
      stripe.failWith = null;
    }
  });
});
