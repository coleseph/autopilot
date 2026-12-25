/**
 * T-508 part 2b billing.sync (real Postgres 16 + DBOS in-process, FakeStripe):
 * entitlements from Stripe state only, out-of-order events, the duplicate-card block with cancel,
 * refund and one notice (S1, AB-06), a unique violation counted as a duplicate, and checkpoints
 * without Stripe ids.
 */
import { randomBytes, randomUUID } from 'node:crypto';
import type { StripeSubscriptionSnapshot } from '@autopilot/billing';
import { FakeStripe } from '@autopilot/billing/testing';
import { claimPaymentFingerprint, loadEntitlements, type DataAccess } from '@autopilot/db';
import {
  createTestDatabase,
  DATABASE_URL,
  type TestDatabase,
  loginDataAccess,
} from '@autopilot/db/testing';
import { afterAll, beforeAll, describe, expect, it as vitestIt } from 'vitest';
import { configureEngine, launchEngine, shutdownEngine } from '../workflows/engine.js';
import { reconcileBilling } from './reconcile.js';
import { registerBillingSync } from './sync.js';

import { testTraceOrigin } from '@autopilot/contracts/testing';
import { originIt } from '@autopilot/observability/testing';

const it = originIt(vitestIt);
const NOW = new Date('2026-12-19T12:00:00Z');
const KEY = randomBytes(32);
const KEY2 = randomBytes(32);
const DAY = 86_400_000;

const sub = (
  id: string,
  customerId: string,
  card: string | null,
  o: Partial<StripeSubscriptionSnapshot> = {},
): StripeSubscriptionSnapshot => ({
  id,
  customerId,
  status: 'active',
  priceLookupKey: 'autopilot_pro_monthly',
  periodEnd: new Date(NOW.getTime() + 20 * DAY),
  cancelAtPeriodEnd: false,
  cardFingerprint: card,
  ...o,
});

describe.skipIf(DATABASE_URL === undefined)('T-508 billing.sync workflow', () => {
  let tdb: TestDatabase;
  let data: DataAccess;
  let workflow: ReturnType<typeof registerBillingSync>;
  let rotated: ReturnType<typeof registerBillingSync>;
  const stripe = new FakeStripe();
  const users: Record<string, string> = {};

  const q = <T extends Record<string, unknown>>(text: string, args: unknown[] = []) =>
    tdb.pool.query<T>(text, args);

  const addUser = async (n: string, customer: string | null) => {
    const id = randomUUID();
    await q('INSERT INTO users (id, workos_user_id, email) VALUES ($1, $2, $3)', [
      id,
      `w_${n}${id.slice(0, 6)}`,
      `${n}@x.test`,
    ]);
    if (customer !== null)
      await q('INSERT INTO billing_customers (user_id, stripe_customer_id) VALUES ($1, $2)', [
        id,
        customer,
      ]);
    users[n] = id;
    return id;
  };

  const run = (userId: string, stripeEventId: string | null = null, wf = workflow) =>
    wf.run({ userId, stripeEventId }, { workflowId: `t-${randomUUID()}` });
  const plan = async (userId: string) =>
    (await data.withUserTx(userId, (tx) => loadEntitlements(tx, userId))).planKey;
  const count = async (text: string, args: unknown[]) =>
    (await q<{ n: number }>(text, args)).rows[0]?.n ?? -1;

  beforeAll(async () => {
    tdb = await createTestDatabase();
    const url = new URL(`/${tdb.name}`, DATABASE_URL).href;
    data = await loginDataAccess(tdb, 'worker', { max: 6 });
    configureEngine({ systemDatabaseUrl: url, logLevel: 'error' });
    workflow = registerBillingSync(
      { data, stripe, fingerprintKeys: [{ version: 1, key: KEY }], now: () => NOW },
      'test',
    );
    rotated = registerBillingSync(
      {
        data,
        stripe,
        fingerprintKeys: [
          { version: 1, key: KEY },
          { version: 2, key: KEY2 },
        ],
        now: () => NOW,
      },
      'rotated',
    );
    await launchEngine();
  }, 60_000);
  afterAll(async () => {
    await shutdownEngine();
    await data.close();
    await tdb.drop();
  });

  it('a user without a Stripe customer stays free and nothing is fetched', async () => {
    const u = await addUser('nocust', null);
    const before = stripe.listCount;
    await expect(run(u)).resolves.toEqual({ kind: 'no_customer' });
    expect(stripe.listCount).toBe(before);
    expect(await plan(u)).toBe('free');
  });

  it('an active pro subscription grants pro, audits the change and marks the event processed', async () => {
    const u = await addUser('pro', 'cus_pro1');
    stripe.put(sub('sub_pro1', 'cus_pro1', 'fp_card_pro1'), { paid: true });
    await q(
      "INSERT INTO stripe_webhook_events (stripe_event_id, type, payload_sha256) VALUES ('evt_pro1', 'invoice.paid', 'x')",
    );
    await expect(run(u, 'evt_pro1')).resolves.toMatchObject({
      kind: 'synced',
      subscriptions: 1,
      planChanged: true,
      newlyBlocked: 0,
      cancelled: 0,
    });
    expect(await plan(u)).toBe('pro');
    expect(
      await count(
        "SELECT count(*)::int AS n FROM audit_events WHERE user_id = $1 AND action = 'billing.entitlements_changed'",
        [u],
      ),
    ).toBe(1);
    const fp = await q<{ active: boolean; hmac: string }>(
      "SELECT active, encode(fingerprint_hmac, 'hex') AS hmac FROM payment_fingerprints WHERE user_id = $1",
      [u],
    );
    expect(fp.rows).toHaveLength(1);
    expect(fp.rows[0]?.active).toBe(true);
    // Stored as an HMAC, never Stripe's own token.
    expect(fp.rows[0]?.hmac).not.toContain(Buffer.from('fp_card_pro1').toString('hex'));
    const ev = await q<{ processed: boolean }>(
      "SELECT processed_at IS NOT NULL AS processed FROM stripe_webhook_events WHERE stripe_event_id = 'evt_pro1'",
    );
    expect(ev.rows[0]?.processed).toBe(true);
    // A second run with nothing new changes nothing.
    await expect(run(u)).resolves.toMatchObject({ planChanged: false });
  });

  it('Stripe state wins over event order: a canceled subscription gives free (test 7)', async () => {
    const u = await addUser('order', 'cus_order1');
    stripe.put(sub('sub_order1', 'cus_order1', 'fp_card_order1'));
    await run(u);
    expect(await plan(u)).toBe('pro');
    // A late "updated(active)" event arrives after the delete: Stripe holds the canceled state.
    stripe.put(sub('sub_order1', 'cus_order1', 'fp_card_order1', { status: 'canceled' }));
    await run(u, 'evt_orderlate');
    expect(await plan(u)).toBe('free');
    const fp = await q<{ active: boolean }>(
      'SELECT active FROM payment_fingerprints WHERE user_id = $1',
      [u],
    );
    expect(fp.rows.map((r) => r.active)).toEqual([false]);
  });

  it('a card that already pays for another account is blocked, cancelled and refunded once (S1)', async () => {
    const holder = await addUser('holder', 'cus_holder1');
    const dup = await addUser('dup', 'cus_dup1');
    stripe.put(sub('sub_holder1', 'cus_holder1', 'fp_shared_card'));
    await run(holder);
    expect(await plan(holder)).toBe('pro');

    stripe.put(sub('sub_dup1', 'cus_dup1', 'fp_shared_card'), { paid: true });
    await expect(run(dup)).resolves.toMatchObject({ newlyBlocked: 1, cancelled: 1 });
    expect(await plan(dup)).toBe('free');
    expect(await plan(holder)).toBe('pro');
    expect(stripe.calls.filter((c) => c.subscriptionId === 'sub_dup1')).toEqual([
      {
        op: 'cancel',
        subscriptionId: 'sub_dup1',
        idempotencyKey: 'autopilot:block:cancel:sub_dup1',
      },
      {
        op: 'refund',
        subscriptionId: 'sub_dup1',
        idempotencyKey: 'autopilot:block:refund:sub_dup1',
      },
    ]);
    const blocked = await q<{ blocked_reason: string | null }>(
      'SELECT blocked_reason FROM subscriptions WHERE user_id = $1',
      [dup],
    );
    expect(blocked.rows.map((r) => r.blocked_reason)).toEqual(['duplicate_payment_method']);

    // The cancellation webhook syncs again; and a reactivated copy would stay blocked.
    await run(dup, 'evt_dupcancelled');
    stripe.put(sub('sub_dup1', 'cus_dup1', 'fp_shared_card'));
    await expect(run(dup)).resolves.toMatchObject({ newlyBlocked: 0, cancelled: 1 });
    expect(await plan(dup)).toBe('free');
    // Stripe saw one cancel key and one refund key in total; the user got one notice.
    expect(
      stripe.calls.filter((c) => c.subscriptionId === 'sub_dup1' && c.op === 'refund'),
    ).toHaveLength(1);
    expect(
      await count(
        "SELECT count(*)::int AS n FROM outbox WHERE user_id = $1 AND topic = 'notify.billing_blocked'",
        [dup],
      ),
    ).toBe(1);
    expect(
      await count(
        "SELECT count(*)::int AS n FROM audit_events WHERE user_id = $1 AND action = 'billing.duplicate_blocked' AND reason = 'policy'",
        [dup],
      ),
    ).toBe(1);
  });

  it('two accounts syncing one new card at once: exactly one holds it, no error', async () => {
    const a = await addUser('raceA', 'cus_raceA');
    const b = await addUser('raceB', 'cus_raceB');
    stripe.put(sub('sub_raceA', 'cus_raceA', 'fp_race_card'));
    stripe.put(sub('sub_raceB', 'cus_raceB', 'fp_race_card'));
    await Promise.all([run(a), run(b)]);
    const plans = [await plan(a), await plan(b)].sort();
    expect(plans).toEqual(['free', 'pro']);
    expect(
      await count(
        'SELECT count(*)::int AS n FROM payment_fingerprints WHERE user_id = ANY($1) AND active',
        [[a, b]],
      ),
    ).toBe(1);
  });

  it('a unique violation on the active-card index is a duplicate, not a crash (carry-over 3)', async () => {
    const c = await addUser('uvC', null);
    const d = await addUser('uvD', null);
    const hmac = randomBytes(32);
    const scope = (userId: string) => ({
      scope: 'billing_sync' as const,
      userId,
      reason: 'test unique violation',
      trace: testTraceOrigin(),
    });
    let release: () => void = () => undefined;
    const held = new Promise<void>((r) => {
      release = r;
    });
    let inserted: () => void = () => undefined;
    const ready = new Promise<void>((r) => {
      inserted = r;
    });
    // C inserts an active row for the card without the advisory lock and holds it uncommitted.
    const first = data.withSystemTx(scope(c), async (tx) => {
      await tx.execute(
        `INSERT INTO payment_fingerprints (user_id, stripe_subscription_id, fingerprint_hmac, active)
         VALUES ('${c}', 'sub_uvC', '\\x${hmac.toString('hex')}', true)` as never,
      );
      inserted();
      await held;
    });
    await ready;
    // D passes the "active elsewhere" check (C's row is invisible), then waits on the index.
    const second = data.withSystemTx(scope(d), (tx) =>
      claimPaymentFingerprint(tx, d, {
        stripeSubscriptionId: 'sub_uvD',
        hashes: [{ hmac, keyVersion: 1 }],
        wantsActive: true,
      }),
    );
    await new Promise((r) => setTimeout(r, 300));
    release();
    await first;
    await expect(second).resolves.toBe('duplicate');
    const rows = await q<{ active: boolean }>(
      'SELECT active FROM payment_fingerprints WHERE user_id = $1',
      [d],
    );
    expect(rows.rows.map((r) => r.active)).toEqual([false]);
  });

  it('after a K_billing rotation a card held under the old key is still a duplicate', async () => {
    const holder = await addUser('rotHolder', 'cus_rotHolder');
    const dup = await addUser('rotDup', 'cus_rotDup');
    stripe.put(sub('sub_rotHolder', 'cus_rotHolder', 'fp_rot_card'));
    await run(holder); // stored under v1
    stripe.put(sub('sub_rotDup', 'cus_rotDup', 'fp_rot_card'));
    await expect(run(dup, null, rotated)).resolves.toMatchObject({ newlyBlocked: 1 });
    expect(await plan(dup)).toBe('free');
    // New rows are stored under the current (highest) key version.
    const kv = await q<{ key_version: number }>(
      'SELECT key_version FROM payment_fingerprints WHERE user_id = $1',
      [dup],
    );
    expect(kv.rows.map((r) => r.key_version)).toEqual([2]);
  });

  it('a card support cleared for this account may pay here; the other account keeps it', async () => {
    const holder = await addUser('excHolder', 'cus_excHolder');
    const other = await addUser('excOther', 'cus_excOther');
    stripe.put(sub('sub_excHolder', 'cus_excHolder', 'fp_exc_card'));
    await run(holder);
    stripe.put(sub('sub_excOther1', 'cus_excOther', 'fp_exc_card'));
    await run(other);
    expect(await plan(other)).toBe('free');
    // Support's exception (written by support_billing_allow_card; tested in packages/db).
    await q(
      `INSERT INTO billing_card_exceptions (user_id, fingerprint_hmac, key_version, ticket_ref, granted_by)
       SELECT user_id, fingerprint_hmac, key_version, 'SUP-1', $2 FROM payment_fingerprints WHERE user_id = $1`,
      [other, randomUUID()],
    );
    // The user subscribes again with the same card.
    stripe.put(sub('sub_excOther2', 'cus_excOther', 'fp_exc_card'));
    await expect(run(other)).resolves.toMatchObject({ newlyBlocked: 0 });
    expect(await plan(other)).toBe('pro');
    expect(await plan(holder)).toBe('pro');
  });

  it('an aborted reconcile (scheduler timeout) starts nothing and skips the Stripe count', async () => {
    const stop = new AbortController();
    stop.abort();
    const r = await reconcileBilling(
      { data, workflow, now: () => new Date(NOW.getTime() - 86_400_000) },
      stop.signal,
    );
    expect(r).toMatchObject({ started: 0, duplicateCustomers: null });
  });

  it('the nightly reconcile re-syncs paid and recently changed accounts once per day', async () => {
    const before = stripe.listCount;
    const first = await reconcileBilling({ data, workflow, now: () => NOW });
    expect(first.started).toBeGreaterThan(0);
    // Every account is synced right now, so none is stale.
    expect(first.stale).toBe(0);
    // Same day: the same workflow ids, so nothing new runs.
    await new Promise((r) => setTimeout(r, 500));
    const afterFirst = stripe.listCount;
    expect(afterFirst).toBeGreaterThan(before);
    await reconcileBilling({ data, workflow, now: () => NOW });
    await new Promise((r) => setTimeout(r, 500));
    expect(stripe.listCount).toBe(afterFirst);
    // A day later the last sync is older than 26 hours: stale, and reported.
    const stale: number[] = [];
    const later = await reconcileBilling({
      data,
      workflow,
      now: () => new Date(NOW.getTime() + 2 * DAY),
      onStale: (n) => stale.push(n),
    });
    expect(later.stale).toBe(later.started);
    expect(stale).toEqual([later.started]);
    expect(later.duplicateCustomers).toBeNull();
  });

  it('reconcile flags an account that owns two Stripe customers (orphan after 24 h)', async () => {
    const owner =
      (
        await q<{ user_id: string }>(
          'SELECT user_id FROM subscriptions WHERE stripe_subscription_id IS NOT NULL LIMIT 1',
        )
      ).rows[0]?.user_id ?? '';
    stripe.extraCustomers.push({ id: 'cus_orphanA', userId: owner });
    stripe.extraCustomers.push({ id: 'cus_orphanB', userId: owner });
    const flagged: number[] = [];
    const r = await reconcileBilling({
      data,
      workflow,
      stripe,
      now: () => new Date(NOW.getTime() + 3 * DAY),
      onDuplicateCustomers: (n) => flagged.push(n),
    });
    expect(r.duplicateCustomers).toBe(1);
    expect(flagged).toEqual([1]);
  });

  it('checkpoints hold counts only: no Stripe ids or card data', async () => {
    const res = await q<{ output: string | null }>('SELECT output FROM dbos.operation_outputs');
    const all = res.rows.map((r) => r.output ?? '').join('\n');
    expect(all).not.toMatch(/sub_|cus_|fp_/u);
  });
});
