/**
 * T-508 part 3b meter reporter (real Postgres 16, FakeStripe): pending applications usage reaches
 * the Stripe Meter once, with identifier = usage_ledger.id and one call in flight per customer;
 * free-plan and non-billed meters stay local; rows older than 30 days are alerted, never sent.
 */
import { testTraceOrigin } from '@autopilot/contracts/testing';
import { randomUUID } from 'node:crypto';
import { FakeStripe } from '@autopilot/billing/testing';
import { applyTransition, recordUsage, type DataAccess, type UsageMeter } from '@autopilot/db';
import {
  createTestDatabase,
  DATABASE_URL,
  insertTestSnapshot,
  type TestDatabase,
  loginDataAccess,
} from '@autopilot/db/testing';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it as vitestIt } from 'vitest';
import { METER_EVENT_NAME, reportMeterUsage } from './meter.js';

import { originIt } from '@autopilot/observability/testing';

const it = originIt(vitestIt);
const NOW = new Date('2026-12-19T12:00:00Z');
const DAY = 86_400_000;

describe.skipIf(DATABASE_URL === undefined)('T-508 billing.meter_report', () => {
  let tdb: TestDatabase;
  let data: DataAccess;

  const q = <T extends Record<string, unknown>>(text: string, args: unknown[] = []) =>
    tdb.pool.query<T>(text, args);
  const addUser = async (customer: string | null) => {
    const id = randomUUID();
    await q('INSERT INTO users (id, workos_user_id, email) VALUES ($1, $2, $3)', [
      id,
      `w_${id.slice(0, 8)}`,
      `${id.slice(0, 8)}@x.test`,
    ]);
    if (customer !== null)
      await q('INSERT INTO billing_customers (user_id, stripe_customer_id) VALUES ($1, $2)', [
        id,
        customer,
      ]);
    return id;
  };
  const usage = (userId: string, meter: UsageMeter, ageDays: number, quantity = 1) =>
    data.withUserTx(userId, (tx) =>
      recordUsage(tx, {
        userId,
        meter,
        quantity,
        sourceId: randomUUID(),
        at: new Date(NOW.getTime() - ageDays * DAY),
      }),
    );
  const states = async (userId: string) =>
    (
      await q<{ meter_state: string; n: number }>(
        `SELECT meter_state, count(*)::int AS n FROM usage_ledger WHERE user_id = $1
          GROUP BY meter_state ORDER BY meter_state`,
        [userId],
      )
    ).rows;

  beforeAll(async () => {
    tdb = await createTestDatabase();
    data = await loginDataAccess(tdb, 'worker');
  }, 60_000);
  afterAll(async () => {
    await data.close();
    await tdb.drop();
  });

  it('sends pending usage once, keeps free and unbilled usage local, expires old rows', async () => {
    const stripe = new FakeStripe();
    const pro = await addUser('cus_meterpro');
    const pro2 = await addUser('cus_meterpro2');
    const free = await addUser(null);
    for (let i = 0; i < 5; i += 1) await usage(pro, 'applications_submitted', 1);
    await usage(pro, 'applications_submitted', 31); // too old for Stripe
    await usage(pro, 'voice_seconds', 0, 90); // not billed by Stripe
    for (let i = 0; i < 3; i += 1) await usage(pro2, 'applications_submitted', 2);
    await usage(free, 'applications_submitted', 0);

    // The scheduler's timeout already fired: nothing is sent, and every row is still there next run.
    const stop = new AbortController();
    stop.abort();
    await expect(
      reportMeterUsage({ data, stripe, now: () => NOW }, stop.signal),
    ).resolves.toMatchObject({ sent: 0, local: 0, expired: 0 });

    const expired: number[] = [];
    const first = await reportMeterUsage({
      data,
      stripe,
      now: () => NOW,
      onExpired: (n) => expired.push(n),
    });
    expect(first).toEqual({ users: 3, sent: 8, local: 1, expired: 1, failedUsers: 0 });
    expect(expired).toEqual([1]);
    expect(stripe.maxMeterInFlight).toBe(1);
    expect(stripe.meterEvents.every((e) => e.eventName === METER_EVENT_NAME)).toBe(true);
    const ids = (
      await q<{ id: string }>("SELECT id FROM usage_ledger WHERE meter_state = 'sent' ORDER BY id")
    ).rows.map((r) => r.id);
    expect(stripe.meterEvents.map((e) => e.identifier).sort()).toEqual(ids);
    expect(await states(pro)).toEqual([
      { meter_state: 'expired', n: 1 },
      { meter_state: 'local', n: 1 },
      { meter_state: 'sent', n: 5 },
    ]);
    expect(await states(free)).toEqual([{ meter_state: 'local', n: 1 }]);

    const again = await reportMeterUsage({ data, stripe, now: () => NOW });
    expect(again).toEqual({ users: 0, sent: 0, local: 0, expired: 0, failedUsers: 0 });
    expect(stripe.meterEvents).toHaveLength(8);
  });

  it('keeps rows pending when Stripe fails, and sends them on the next run', async () => {
    const stripe = new FakeStripe();
    const u = await addUser('cus_meterdown');
    await usage(u, 'applications_submitted', 0);
    stripe.failWith = new Error('stripe down');
    const down = await reportMeterUsage({ data, stripe, now: () => NOW });
    expect(down).toMatchObject({ sent: 0, failedUsers: 1 });
    expect(await states(u)).toEqual([{ meter_state: 'pending', n: 1 }]);
    stripe.failWith = null;
    const up = await reportMeterUsage({ data, stripe, now: () => NOW });
    expect(up).toMatchObject({ sent: 1, failedUsers: 0 });
    expect(stripe.meterEvents[0]).toMatchObject({ customerId: 'cus_meterdown', value: 1 });
  });

  it('never bills an undone submit, and bills it again once re-submitted', async () => {
    const stripe = new FakeStripe();
    const u = await addUser('cus_meterundo');
    const app = (
      await q<{ id: string }>(
        "INSERT INTO applications (user_id, state, lane, ats) VALUES ($1, 'matched', 'one_tap', 'greenhouse') RETURNING id",
        [u],
      )
    ).rows[0]?.id as string;
    await insertTestSnapshot(tdb.pool, u, app);
    const step = (event: Parameters<typeof applyTransition>[1]['event'], extra: object = {}) =>
      data.withUserTx(u, (tx) =>
        applyTransition(tx, {
          applicationId: app,
          event,
          actor: `user:${u}`,
          trace: testTraceOrigin(),
          ...extra,
        }),
      );
    const observed = () => step('mark_submitted_manually', { reason: 'extension_observed' });
    for (const e of ['queue', 'start_draft', 'draft_ready', 'route_to_lane'] as const)
      await step(e);
    await observed();
    await step('undo_observed_submit');
    await insertTestSnapshot(tdb.pool, u, app); // the re-submit is a new attempt with its own snapshot

    const afterUndo = await reportMeterUsage({ data, stripe, now: () => new Date() });
    expect(afterUndo.sent).toBe(0);
    expect(stripe.meterEvents).toEqual([]);
    expect(await states(u)).toEqual([{ meter_state: 'voided', n: 1 }]);

    await observed();
    const resubmitted = await reportMeterUsage({ data, stripe, now: () => new Date() });
    expect(resubmitted.sent).toBe(1);
    expect(await states(u)).toEqual([{ meter_state: 'sent', n: 1 }]);

    // Undone after Stripe has it: nothing to void, so a manual credit is audited.
    await step('undo_observed_submit');
    expect(await states(u)).toEqual([{ meter_state: 'sent', n: 1 }]);
    const audit = await q<{ target_id: string }>(
      "SELECT target_id FROM audit_events WHERE user_id = $1 AND action = 'billing.usage_credit_needed'",
      [u],
    );
    expect(audit.rows).toEqual([{ target_id: app }]);

    // Submitted for real again (a third attempt, with its own snapshot): the flagged credit is
    // cancelled, once, and nothing is re-sent.
    await insertTestSnapshot(tdb.pool, u, app);
    await observed();
    const cancelled = await q<{ n: number }>(
      "SELECT count(*)::int AS n FROM audit_events WHERE user_id = $1 AND action = 'billing.usage_credit_cancelled'",
      [u],
    );
    expect(cancelled.rows[0]?.n).toBe(1);
    expect((await reportMeterUsage({ data, stripe, now: () => new Date() })).sent).toBe(0);
  });

  it('the app role cannot list other users’ usage or call the meter function', async () => {
    const u = await addUser(null);
    // The API connects as the app login; the worker facade's user transactions run as the worker.
    const appData = await loginDataAccess(tdb, 'app', { max: 1 });
    const err = await appData
      .withUserTx(u, (tx) => tx.execute(sql`SELECT * FROM app_billing_meter_users(10)`))
      .then(
        () => 'no error',
        (e: unknown) => String((e as { cause?: unknown }).cause ?? e),
      );
    await appData.close();
    expect(err).toMatch(/permission denied/);
  });
});
