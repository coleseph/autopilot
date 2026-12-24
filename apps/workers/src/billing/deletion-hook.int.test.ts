/**
 * T-508 carry-over: account deletion cancels every live Stripe subscription before the database
 * delete, idempotently, and leaves users without a customer alone (real Postgres 16, FakeStripe).
 */
import { randomUUID } from 'node:crypto';
import type { StripeSubscriptionSnapshot } from '@autopilot/billing';
import { FakeStripe } from '@autopilot/billing/testing';
import { type DataAccess } from '@autopilot/db';
import {
  createTestDatabase,
  DATABASE_URL,
  type TestDatabase,
  loginDataAccess,
} from '@autopilot/db/testing';
import { afterAll, beforeAll, describe, expect, it as vitestIt } from 'vitest';
import { stripeDeletionHook } from './deletion-hook.js';

import { originIt } from '@autopilot/observability/testing';

const it = originIt(vitestIt);
const sub = (id: string, customerId: string, status: string): StripeSubscriptionSnapshot => ({
  id,
  customerId,
  status,
  priceLookupKey: 'autopilot_pro_monthly',
  periodEnd: null,
  cancelAtPeriodEnd: false,
  cardFingerprint: null,
});

describe.skipIf(DATABASE_URL === undefined)('T-508 Stripe deletion hook', () => {
  let tdb: TestDatabase;
  let data: DataAccess;

  const addUser = async (customer: string | null) => {
    const id = randomUUID();
    await tdb.pool.query('INSERT INTO users (id, workos_user_id, email) VALUES ($1, $2, $3)', [
      id,
      `w_${id.slice(0, 8)}`,
      `${id.slice(0, 8)}@x.test`,
    ]);
    if (customer !== null)
      await tdb.pool.query(
        'INSERT INTO billing_customers (user_id, stripe_customer_id) VALUES ($1, $2)',
        [id, customer],
      );
    return id;
  };

  beforeAll(async () => {
    tdb = await createTestDatabase();
    data = await loginDataAccess(tdb, 'worker');
  }, 60_000);
  afterAll(async () => {
    await data.close();
    await tdb.drop();
  });

  it('cancels live subscriptions once, skips ended ones, and repeats nothing on a retry', async () => {
    const stripe = new FakeStripe();
    stripe.put(sub('sub_live', 'cus_del1', 'active'));
    stripe.put(sub('sub_due', 'cus_del1', 'past_due'));
    stripe.put(sub('sub_old', 'cus_del1', 'canceled'));
    stripe.put(sub('sub_other', 'cus_del2', 'active'));
    const user = await addUser('cus_del1');
    await addUser('cus_del2');
    const hook = stripeDeletionHook({ data, stripe });
    expect(hook.name).toBe('stripe.cancel');

    await hook.run(user);
    await hook.run(user);

    expect(stripe.calls).toEqual([
      {
        op: 'cancel',
        subscriptionId: 'sub_live',
        idempotencyKey: 'autopilot:delete:cancel:sub_live',
      },
      {
        op: 'cancel',
        subscriptionId: 'sub_due',
        idempotencyKey: 'autopilot:delete:cancel:sub_due',
      },
    ]);
    expect(stripe.get('sub_other')?.status).toBe('active');
  });

  it('does nothing for a user who never had a customer', async () => {
    const stripe = new FakeStripe();
    await stripeDeletionHook({ data, stripe }).run(await addUser(null));
    expect(stripe.listCount).toBe(0);
  });

  it('fails when Stripe is down, so the deletion stops before the database delete', async () => {
    const stripe = new FakeStripe();
    stripe.failWith = new Error('stripe down');
    const user = await addUser('cus_del3');
    await expect(stripeDeletionHook({ data, stripe }).run(user)).rejects.toThrow('stripe down');
  });
});
