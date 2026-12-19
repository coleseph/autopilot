/**
 * T-508 part 1 (docs/design/T-508.md sections 3 and 6): the plan lives in one row that only the billing
 * sync can write (TM-BIL-02, test 9), the free plan is the default, and one card pays for one
 * account (S1, AB-06). Real Postgres.
 */
import { randomUUID } from 'node:crypto';
import { PLAN_CATALOG, freeEntitlements, type Entitlements } from '@autopilot/core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { sql } from 'drizzle-orm';
import { createDatabase, type Database } from './client.js';
import { loadEntitlements, writeEntitlements } from './billing.js';
import { withSystemTx, withUserTx } from './tx.js';
import { createTestDatabase, DATABASE_URL, type TestDatabase } from './__tests__/db.js';

const PRO: Entitlements = {
  ...PLAN_CATALOG.plans.pro,
  planKey: 'pro',
  catalogVersion: PLAN_CATALOG.version,
  source: 'stripe',
};

function code(err: unknown): string | undefined {
  const e = err as { code?: string; cause?: { code?: string } };
  return e.code ?? e.cause?.code;
}
async function failure(fn: () => Promise<unknown>): Promise<string | undefined> {
  try {
    await fn();
    return undefined;
  } catch (err) {
    return code(err) ?? 'unknown';
  }
}

describe.skipIf(DATABASE_URL === undefined)('T-508 entitlements and billing tables', () => {
  let tdb: TestDatabase;
  let db: Database;
  const A = randomUUID();
  const B = randomUUID();
  const sync = <T>(userId: string, fn: Parameters<typeof withSystemTx<T>>[2]) =>
    withSystemTx(db, { scope: 'billing_sync', userId, reason: 'test sync', traceId: 't' }, fn);
  const asUser = <T>(userId: string, fn: Parameters<typeof withUserTx<T>>[2]) =>
    withUserTx(db, userId, fn);

  beforeAll(async () => {
    tdb = await createTestDatabase();
    db = createDatabase(tdb.pool);
    for (const [id, n] of [
      [A, 'a'],
      [B, 'b'],
    ] as const)
      await tdb.pool.query('INSERT INTO users (id, workos_user_id, email) VALUES ($1,$2,$3)', [
        id,
        `w_${n}`,
        `${n}@x.test`,
      ]);
  });
  afterAll(async () => {
    await tdb.drop();
  });

  it('is the free plan when there is no row', async () => {
    expect(await asUser(A, (tx) => loadEntitlements(tx, A))).toEqual(freeEntitlements());
  });

  it('is written only by the billing sync, and read back for its owner', async () => {
    const r = await sync(A, (tx) => writeEntitlements(tx, A, PRO));
    expect(r).toEqual({ changed: true, previous: null });
    expect(await asUser(A, (tx) => loadEntitlements(tx, A))).toEqual(PRO);
    expect((await sync(A, (tx) => writeEntitlements(tx, A, PRO))).changed).toBe(false);
    expect(await sync(A, (tx) => writeEntitlements(tx, A, freeEntitlements()))).toEqual({
      changed: true,
      previous: 'pro',
    });
  });

  it('cannot be changed by the app role, even for the user’s own rows', async () => {
    await sync(A, (tx) => writeEntitlements(tx, A, PRO));
    // Permission denied on the table, not an RLS filter: the privilege itself is gone.
    expect(
      await failure(() => asUser(A, (tx) => writeEntitlements(tx, A, freeEntitlements()))),
    ).toBe('42501');
    for (const statement of [
      "UPDATE entitlements SET plan_key = 'pro', daily_cap = 25",
      'DELETE FROM entitlements',
      "INSERT INTO entitlements (user_id, plan_key, catalog_version, daily_cap, weekly_cap, voice_minutes_month, agent_drafts_week, source) VALUES (gen_random_uuid(), 'pro', 1, 25, 100, 300, 20, 'stripe')",
      "INSERT INTO subscriptions (user_id, status, plan) VALUES (gen_random_uuid(), 'active', 'pro')",
      "UPDATE subscriptions SET status = 'active'",
      'DELETE FROM subscriptions',
    ])
      expect(
        await failure(() =>
          asUser(A, async (tx) => {
            await tx.execute(sqlText(statement));
          }),
        ),
        statement,
      ).toBe('42501');
  });

  it('is writable only under the billing_sync scope, for the user it names', async () => {
    // Another scope acting for the same user cannot write the plan.
    const otherScope = await failure(() =>
      withSystemTx(db, { scope: 'matching', userId: A, reason: 'test', traceId: 't' }, (tx) =>
        writeEntitlements(tx, A, PRO),
      ),
    );
    expect(otherScope).toBe('42501');
    // The billing scope for user B cannot write user A's row.
    const wrongUser = await failure(() => sync(B, (tx) => writeEntitlements(tx, A, PRO)));
    expect(wrongUser).toBe('42501');
    // User B cannot read A's row.
    expect(await asUser(B, (tx) => loadEntitlements(tx, A))).toEqual(freeEntitlements());
  });

  it('refuses a nonsense row at the database', async () => {
    await expect(
      tdb.pool.query(
        "INSERT INTO entitlements (user_id, plan_key, catalog_version, daily_cap, weekly_cap, voice_minutes_month, agent_drafts_week, source) VALUES ($1, 'pro', 1, -1, 100, 300, 20, 'stripe')",
        [B],
      ),
    ).rejects.toMatchObject({ code: '23514' });
    await expect(
      tdb.pool.query(
        "INSERT INTO entitlements (user_id, plan_key, catalog_version, daily_cap, weekly_cap, voice_minutes_month, agent_drafts_week, source) VALUES ($1, 'pro', 1, 25, 100, 300, 20, 'client')",
        [B],
      ),
    ).rejects.toMatchObject({ code: '23514' });
  });

  it('S1: one active subscription per card, at the database', async () => {
    const insert = (user: string, sub: string, active: boolean) =>
      tdb.pool.query(
        'INSERT INTO payment_fingerprints (fingerprint_hmac, user_id, stripe_subscription_id, active) VALUES ($1,$2,$3,$4)',
        ['f'.repeat(64), user, sub, active],
      );
    await insert(A, 'sub_1', true);
    await expect(insert(B, 'sub_2', true)).rejects.toMatchObject({ code: '23505' });
    await insert(B, 'sub_3', false); // an inactive record does not hold the card
    await tdb.pool.query(
      "UPDATE payment_fingerprints SET active = false WHERE stripe_subscription_id = 'sub_1'",
    );
    await insert(B, 'sub_4', true);
  });

  it('maps a Stripe customer to its user only through the billing scopes', async () => {
    const link = (
      userId: string,
      customer: string,
      scope: 'billing_customer_link' | 'billing_sync',
    ) =>
      withSystemTx(db, { scope, userId, reason: 'test link', traceId: 't' }, async (tx) => {
        await tx.execute(
          sql`INSERT INTO billing_customers (stripe_customer_id, user_id) VALUES (${customer}, ${userId})`,
        );
      });
    await link(A, 'cus_A', 'billing_customer_link');
    // The sync scope may read but never create the link; another user's link cannot be forged.
    expect(await failure(() => link(A, 'cus_X', 'billing_sync'))).toBe('42501');
    expect(
      await failure(() =>
        withSystemTx(
          db,
          { scope: 'billing_customer_link', userId: B, reason: 't', traceId: 't' },
          (tx) =>
            tx.execute(
              sql`INSERT INTO billing_customers (stripe_customer_id, user_id) VALUES ('cus_Y', ${A})`,
            ),
        ),
      ),
    ).toBe('42501');
    // The webhook scope has no user and finds the user of a customer.
    const found = await withSystemTx(
      db,
      { scope: 'billing_webhook', reason: 'test lookup', traceId: 't' },
      async (tx) =>
        (
          await tx.execute(
            sql`SELECT user_id FROM billing_customers WHERE stripe_customer_id = 'cus_A'`,
          )
        ).rows,
    );
    expect(found).toEqual([{ user_id: A }]);
    // And it can read nothing else it was not given.
    expect(
      await failure(() =>
        withSystemTx(db, { scope: 'billing_webhook', reason: 't', traceId: 't' }, async (tx) => {
          await tx.execute(sql`SELECT * FROM payment_fingerprints`);
          await tx.execute(
            sql`INSERT INTO payment_fingerprints (fingerprint_hmac, user_id, stripe_subscription_id, active) VALUES ('x', ${A}, 'sub_z', true)`,
          );
        }),
      ),
    ).toBe('42501');
  });

  it('lets the sync see every card but write only its own user’s rows', async () => {
    const seen = await sync(
      B,
      async (tx) =>
        (await tx.execute(sql`SELECT count(*)::int AS n FROM payment_fingerprints`)).rows,
    );
    expect((seen[0] as { n: number }).n).toBeGreaterThan(0);
    expect(
      await failure(() =>
        sync(B, (tx) =>
          tx.execute(
            sql`INSERT INTO payment_fingerprints (fingerprint_hmac, user_id, stripe_subscription_id, active) VALUES ('y', ${A}, 'sub_w', false)`,
          ),
        ),
      ),
    ).toBe('42501');
  });

  it('keeps the system billing tables away from the app role', async () => {
    for (const table of ['billing_customers', 'payment_fingerprints', 'stripe_webhook_events'])
      expect(
        await failure(() =>
          asUser(A, async (tx) => {
            await tx.execute(sqlText(`SELECT * FROM ${table}`));
          }),
        ),
        table,
      ).toBe('42501');
  });
});

function sqlText(text: string) {
  return sql.raw(text);
}
