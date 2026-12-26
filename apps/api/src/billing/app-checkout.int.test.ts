/**
 * T-933 part 1: the app's checkout against real Postgres 16 with FakeStripe. An app request must say
 * which store it is, a web request must not; the platform switch hides the links and refuses the
 * checkout (403 purchase_links_off); the app's success URL carries `from=app`; every app link-out is
 * audited with the client and product and no token; `billing.get` reports the links per platform.
 * Skipped when DATABASE_URL is unset.
 */
import { randomUUID } from 'node:crypto';
import { FakeStripe } from '@autopilot/billing/testing';
import type { DataAccess, DataAccessHandle } from '@autopilot/db';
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

import { originIt } from '@autopilot/observability/testing';

const it = originIt(vitestIt);
const ORIGIN = 'https://app.autopilot.test';
const T0 = new Date('2026-12-19T12:00:30Z');

describe.skipIf(DATABASE_URL === undefined)(
  'T-933 the app checkout and purchase links (real Postgres)',
  () => {
    let tdb: TestDatabase;
    let data: DataAccess;
    // The workers write plans (TM-BIL-02); the API login cannot.
    let worker: DataAccessHandle;
    let app: FastifyInstance;
    const stripe = new FakeStripe();
    const logs: Record<string, unknown>[] = [];
    const clock = T0;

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
    const post = (
      user: string,
      url: string,
      opts: { body?: object; stepUp?: boolean; mobile?: boolean } = {},
    ) =>
      app.inject({
        method: 'POST',
        url,
        headers: {
          'x-test-user': user,
          'x-csrf-token': 'csrf-1',
          ...(opts.mobile === true ? { 'x-test-audience': 'mobile' } : {}),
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
              portalConfigMobile: 'bpc_mobile12345',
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
                      ...(h['x-test-audience'] === 'mobile'
                        ? { audience: 'mobile' as const, pairingId: randomUUID() }
                        : { audience: 'web' as const, sid: 'sid-checkout', csrfToken: 'csrf-1' }),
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

    const setSwitch = (key: string, on: boolean) =>
      q(
        `INSERT INTO feature_flags (key, description, default_value) VALUES ($1, 'test', $2::jsonb)
       ON CONFLICT (key) DO UPDATE SET default_value = EXCLUDED.default_value`,
        [key, JSON.stringify(on)],
      );
    const IOS = { product: 'pro_monthly', client: 'ios', storefront: 'USA' };
    const ANDROID = { product: 'pro_monthly', client: 'android', playToken: 'tok_abc-123' };
    const get = (user: string) =>
      app.inject({
        method: 'GET',
        url: '/v1/billing',
        headers: { 'x-test-user': user, 'x-test-audience': 'mobile' },
      });

    it('an iOS checkout succeeds with from=app and is audited with the client and product only', async () => {
      await setSwitch('billing.links.off.ios', false);
      const u = await addUser();
      const res = await post(u, '/v1/billing/checkout', { body: IOS, mobile: true });
      expect(res.statusCode).toBe(200);
      expect(res.json<{ url: string }>().url).toMatch(/^https:\/\/checkout\.stripe\.com\//);
      expect(stripe.checkouts.at(-1)?.successUrl).toBe(
        `${ORIGIN}/settings/billing?checkout=success&from=app`,
      );
      const rows = await q<{ target_id: string }>(
        "SELECT target_id FROM audit_events WHERE user_id = $1 AND action = 'billing.link_out'",
        [u],
      );
      expect(rows.rows).toEqual([{ target_id: 'ios:pro_monthly' }]);
    });

    it('a web checkout keeps the plain success URL and writes no link-out row', async () => {
      const u = await addUser();
      const res = await post(u, '/v1/billing/checkout', { body: { product: 'pro_monthly' } });
      expect(res.statusCode).toBe(200);
      expect(stripe.checkouts.at(-1)?.successUrl).toBe(
        `${ORIGIN}/settings/billing?checkout=success`,
      );
      const n = await q<{ n: number }>(
        "SELECT count(*)::int AS n FROM audit_events WHERE user_id = $1 AND action = 'billing.link_out'",
        [u],
      );
      expect(n.rows[0]?.n).toBe(0);
    });

    it('refuses a client that does not fit the caller or itself', async () => {
      const u = await addUser();
      const web = await post(u, '/v1/billing/checkout', { body: IOS });
      expect(web.statusCode).toBe(400);
      const bare = await post(u, '/v1/billing/checkout', {
        body: { product: 'pro_monthly' },
        mobile: true,
      });
      expect(bare.statusCode).toBe(400);
      for (const body of [
        { ...IOS, playToken: 'x' },
        { product: 'pro_monthly', client: 'ios' },
        { product: 'pro_monthly', client: 'android' },
        { ...ANDROID, storefront: 'USA' },
        { ...ANDROID, playToken: 'has space' },
        { product: 'pro_monthly', storefront: 'USA' },
      ]) {
        const res = await post(u, '/v1/billing/checkout', { body, mobile: true });
        expect(res.statusCode).toBe(400);
      }
      expect(await customers(u)).toEqual([]);
    });

    it('an Android checkout takes the Play token and also succeeds with from=app', async () => {
      await setSwitch('billing.links.off.android', false);
      const u = await addUser();
      const res = await post(u, '/v1/billing/checkout', { body: ANDROID, mobile: true });
      expect(res.statusCode).toBe(200);
      expect(stripe.checkouts.at(-1)?.successUrl).toContain('from=app');
      const rows = await q<{ target_id: string }>(
        "SELECT target_id FROM audit_events WHERE user_id = $1 AND action = 'billing.link_out'",
        [u],
      );
      expect(rows.rows).toEqual([{ target_id: 'android:pro_monthly' }]);
    });

    it('a platform switch hides that platform at once: billing.get says false, checkout is 403', async () => {
      await setSwitch('billing.links.off.ios', false);
      await setSwitch('billing.links.off.android', false);
      const u = await addUser();
      expect((await get(u)).json<{ purchaseLinks: object }>().purchaseLinks).toEqual({
        ios: true,
        android: true,
      });
      await setSwitch('billing.links.off.ios', true);
      expect((await get(u)).json<{ purchaseLinks: object }>().purchaseLinks).toEqual({
        ios: false,
        android: true,
      });
      const ios = await post(u, '/v1/billing/checkout', { body: IOS, mobile: true });
      expect(ios.statusCode).toBe(403);
      expect(JSON.stringify(ios.json())).toContain('purchase_links_off');
      expect(await customers(u)).toEqual([]);
      const android = await post(u, '/v1/billing/checkout', { body: ANDROID, mobile: true });
      expect(android.statusCode).toBe(200);
      await setSwitch('billing.links.off.ios', false);
      const back = await post(await addUser(), '/v1/billing/checkout', { body: IOS, mobile: true });
      expect(back.statusCode).toBe(200);
    });

    it('the portal opens to the app with step-up on the mobile configuration while links are on, and 403s while the switch is on', async () => {
      await setSwitch('billing.links.off.ios', false);
      await setSwitch('billing.links.off.android', false);
      const u = await addUser();
      // The web checkout links the Stripe customer the portal needs.
      expect(
        (await post(u, '/v1/billing/checkout', { body: { product: 'pro_monthly' } })).statusCode,
      ).toBe(200);
      const res = await post(u, '/v1/billing/portal?client=ios', { mobile: true, stepUp: true });
      expect(res.statusCode).toBe(200);
      expect(res.json<{ url: string }>().url).toMatch(/^https:\/\/billing\.stripe\.com\//);
      expect(stripe.portals.at(-1)?.configurationId).toBe('bpc_mobile12345');
      // Web keeps the account's default portal configuration.
      const web = await post(u, '/v1/billing/portal', { stepUp: true });
      expect(web.statusCode).toBe(200);
      expect(stripe.portals.at(-1)).not.toHaveProperty('configurationId');
      // The platform switch hides Manage payment with the other link, for that platform only.
      await setSwitch('billing.links.off.ios', true);
      const off = await post(u, '/v1/billing/portal?client=ios', { mobile: true, stepUp: true });
      expect(off.statusCode).toBe(403);
      expect(JSON.stringify(off.json())).toContain('purchase_links_off');
      const other = await post(u, '/v1/billing/portal?client=android', {
        mobile: true,
        stepUp: true,
      });
      expect(other.statusCode).toBe(200);
      await setSwitch('billing.links.off.ios', false);
    });

    it('refuses a portal client that does not fit the caller', async () => {
      const u = await addUser();
      const web = await post(u, '/v1/billing/portal?client=ios', { stepUp: true });
      expect(web.statusCode).toBe(400);
      const bare = await post(u, '/v1/billing/portal', { mobile: true, stepUp: true });
      expect(bare.statusCode).toBe(400);
    });
  },
);
