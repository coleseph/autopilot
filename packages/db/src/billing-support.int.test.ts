/**
 * T-508 part 2c, at the database: the support path for a duplicate-card block
 * (support_billing_allow_card), the key-rotation-safe duplicate check (bytea[] overload), the
 * reconcile lister, and who may call each.
 */
import { randomBytes, randomUUID } from 'node:crypto';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { claimPaymentFingerprint, listBillingReconcileUsers } from './billing.js';
import { createDatabase } from './client.js';
import { type DataAccess } from './index.js';
import { withSupportTx } from './support.js';
import {
  createTestDatabase,
  DATABASE_URL,
  loginDataAccess,
  type TestDatabase,
} from './__tests__/db.js';

import { testTraceOrigin } from '@autopilot/contracts/testing';
const pgCode = (err: unknown): string | undefined => {
  for (let e: unknown = err, i = 0; e !== null && e !== undefined && i < 4; i += 1) {
    const c = (e as { code?: unknown }).code;
    if (typeof c === 'string') return c;
    e = (e as { cause?: unknown }).cause;
  }
  return undefined;
};

describe.skipIf(DATABASE_URL === undefined)('T-508 billing support path and card checks', () => {
  let tdb: TestDatabase;
  let pool: pg.Pool;
  let data: DataAccess;
  const holder = randomUUID();
  const blocked = randomUUID();
  const stranger = randomUUID();
  const staff = randomUUID();
  const disabledStaff = randomUUID();
  const grant = randomUUID();
  const strangerGrant = randomUUID();
  const inboxGrant = randomUUID();
  const card = randomBytes(32);
  const cardV2 = randomBytes(32);

  const q = <T extends pg.QueryResultRow>(text: string, args: unknown[] = []) =>
    pool.query<T>(text, args);
  const allow = (staffId: string, userId: string, grantId: string, ticket: string) =>
    withSupportTx(createDatabase(pool), { staffId, traceId: testTraceOrigin().traceId }, (tx) =>
      tx.allowBillingCard(userId, grantId, ticket),
    );
  const sync = (userId: string) => ({
    scope: 'billing_sync' as const,
    userId,
    reason: 'test',
    trace: testTraceOrigin(),
  });
  const reconcile = {
    scope: 'billing_reconcile' as const,
    reason: 'test',
    trace: testTraceOrigin(),
  };

  beforeAll(async () => {
    tdb = await createTestDatabase();
    pool = tdb.pool;
    data = await loginDataAccess(tdb, 'worker', { max: 3 });
    for (const [i, id] of [holder, blocked, stranger].entries())
      await q('INSERT INTO users (id, workos_user_id, email) VALUES ($1, $2, $3)', [
        id,
        `w_bs_${String(i)}`,
        `${String(i)}@bs.test`,
      ]);
    await q(
      "INSERT INTO staff_users (id, auth_subject, email, role) VALUES ($1, 'bs-1', 'agent@corp.test', 'support')",
      [staff],
    );
    await q(
      "INSERT INTO staff_users (id, auth_subject, email, role, disabled_at) VALUES ($1, 'bs-2', 'gone@corp.test', 'support', now())",
      [disabledStaff],
    );
    for (const [id, user] of [
      [grant, blocked],
      [strangerGrant, stranger],
    ] as const)
      await q(
        "INSERT INTO support_access_grants (id, user_id, scopes, expires_at) VALUES ($1, $2, '{account}', now() + interval '1 hour')",
        [id, user],
      );
    // The user's grant for another scope does not cover billing.
    await q(
      "INSERT INTO support_access_grants (id, user_id, scopes, expires_at) VALUES ($1, $2, '{inbox_summary}', now() + interval '1 hour')",
      [inboxGrant, blocked],
    );
    // The holder pays with the card; the blocked user's subscription on it was blocked.
    await q(
      "INSERT INTO payment_fingerprints (user_id, stripe_subscription_id, fingerprint_hmac, key_version, active) VALUES ($1, 'sub_h1', $2, 1, true)",
      [holder, card],
    );
    await q(
      "INSERT INTO payment_fingerprints (user_id, stripe_subscription_id, fingerprint_hmac, key_version, active) VALUES ($1, 'sub_b1', $2, 1, false)",
      [blocked, card],
    );
    await q(
      `INSERT INTO subscriptions (user_id, stripe_customer_id, stripe_subscription_id, status, blocked_reason, synced_at)
       VALUES ($1, 'cus_b', 'sub_b1', 'canceled', 'duplicate_payment_method', now())`,
      [blocked],
    );
    await q(
      `INSERT INTO subscriptions (user_id, stripe_customer_id, stripe_subscription_id, status, synced_at)
       VALUES ($1, 'cus_h', 'sub_h1', 'active', now() - interval '3 days')`,
      [holder],
    );
  }, 60_000);

  afterAll(async () => {
    await data.close();
    await tdb.drop();
  });

  it('without the user’s account grant, with a disabled staff member or without a ticket: refused, nothing changes', async () => {
    await expect(allow(staff, blocked, strangerGrant, 'SUP-42')).rejects.toSatisfy(
      (e) => pgCode(e) === '42501',
    );
    await expect(allow(staff, blocked, inboxGrant, 'SUP-42')).rejects.toSatisfy(
      (e) => pgCode(e) === '42501',
    );
    await expect(allow(disabledStaff, blocked, grant, 'SUP-42')).rejects.toSatisfy(
      (e) => pgCode(e) === '42501',
    );
    await expect(allow(staff, blocked, grant, 'not a ticket!')).rejects.toSatisfy(
      (e) => pgCode(e) === '23514',
    );
    const r = await q<{ n: number }>('SELECT count(*)::int AS n FROM billing_card_exceptions');
    expect(r.rows[0]?.n).toBe(0);
    const s = await q<{ blocked_reason: string | null }>(
      'SELECT blocked_reason FROM subscriptions WHERE user_id = $1',
      [blocked],
    );
    expect(s.rows[0]?.blocked_reason).toBe('duplicate_payment_method');
  });

  it('support clears the card for this account, unblocks it and audits it', async () => {
    await expect(allow(staff, blocked, grant, 'SUP-42')).resolves.toBe(1);
    const ex = await q<{ user_id: string; ticket_ref: string; granted_by: string; same: boolean }>(
      'SELECT user_id, ticket_ref, granted_by, fingerprint_hmac = $1 AS same FROM billing_card_exceptions',
      [card],
    );
    expect(ex.rows).toEqual([
      { user_id: blocked, ticket_ref: 'SUP-42', granted_by: staff, same: true },
    ]);
    const s = await q<{ blocked_reason: string | null }>(
      'SELECT blocked_reason FROM subscriptions WHERE user_id = $1',
      [blocked],
    );
    expect(s.rows[0]?.blocked_reason).toBeNull();
    const audit = await q<{ action: string; actor: string; reason: string | null }>(
      "SELECT action, actor, reason FROM audit_events WHERE user_id = $1 AND action LIKE 'support.%' ORDER BY created_at, action",
      [blocked],
    );
    expect(audit.rows).toContainEqual({
      action: 'support.billing.allow_card',
      actor: `support:${staff}`,
      reason: 'support_ticket',
    });
    // Running it again is harmless: one exception row, nothing left to unblock.
    await expect(allow(staff, blocked, grant, 'SUP-42')).resolves.toBe(0);
    const n = await q<{ n: number }>('SELECT count(*)::int AS n FROM billing_card_exceptions');
    expect(n.rows[0]?.n).toBe(1);
  });

  it('a cleared card claims as excepted for that account and still as duplicate for others', async () => {
    const claim = (userId: string, sub: string) =>
      data.withSystemTx(sync(userId), (tx) =>
        claimPaymentFingerprint(tx, userId, {
          stripeSubscriptionId: sub,
          hashes: [{ hmac: card, keyVersion: 1 }],
          wantsActive: true,
        }),
      );
    await expect(claim(blocked, 'sub_b2')).resolves.toBe('excepted');
    await expect(claim(stranger, 'sub_s1')).resolves.toBe('duplicate');
  });

  it('the duplicate check matches the card under any retained key version', async () => {
    const claim = data.withSystemTx(sync(stranger), (tx) =>
      claimPaymentFingerprint(tx, stranger, {
        stripeSubscriptionId: 'sub_s2',
        hashes: [
          { hmac: cardV2, keyVersion: 2 },
          { hmac: card, keyVersion: 1 },
        ],
        wantsActive: true,
      }),
    );
    await expect(claim).resolves.toBe('duplicate');
    const kv = await q<{ key_version: number; v2: boolean }>(
      "SELECT key_version, fingerprint_hmac = $1 AS v2 FROM payment_fingerprints WHERE stripe_subscription_id = 'sub_s2'",
      [cardV2],
    );
    expect(kv.rows).toEqual([{ key_version: 2, v2: true }]);
  });

  it('the array check refuses an empty or oversized list', async () => {
    await expect(
      q("SELECT app_card_active_elsewhere('{}'::bytea[], $1::uuid)", [stranger]),
    ).rejects.toSatisfy((e) => pgCode(e) === '23514');
    const nine = Array.from({ length: 9 }, () => randomBytes(32));
    await expect(
      q('SELECT app_card_active_elsewhere($1::bytea[], $2::uuid)', [nine, stranger]),
    ).rejects.toSatisfy((e) => pgCode(e) === '23514');
  });

  it('the worker cannot write exceptions; the app cannot call the billing functions', async () => {
    await expect(
      data.withSystemTx(sync(stranger), (tx) =>
        tx.execute(
          `INSERT INTO billing_card_exceptions (user_id, fingerprint_hmac, key_version, ticket_ref, granted_by)
           VALUES ('${stranger}', '\\x00', 1, 'X', '${staff}')` as never,
        ),
      ),
    ).rejects.toSatisfy((e) => pgCode(e) === '42501');
    const c = await pool.connect();
    try {
      await c.query('BEGIN');
      await c.query('SET LOCAL ROLE autopilot_app');
      await expect(
        c.query('SELECT * FROM app_billing_reconcile_users(now(), now())'),
      ).rejects.toSatisfy((e) => pgCode(e) === '42501');
    } finally {
      await c.query('ROLLBACK');
      c.release();
    }
  });

  it('reconcile lists paid and recently changed accounts by id, with staleness', async () => {
    const now = new Date();
    const rows = await data.withSystemTx(reconcile, (tx) =>
      listBillingReconcileUsers(
        tx,
        new Date(now.getTime() - 40 * 86_400_000),
        new Date(now.getTime() - 26 * 3_600_000),
      ),
    );
    const byUser = new Map(rows.map((r) => [r.userId, r.stale]));
    expect(byUser.get(holder)).toBe(true);
    expect(byUser.get(blocked)).toBe(false);
    expect(byUser.has(stranger)).toBe(false);
  });
});
