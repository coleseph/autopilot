/**
 * T-705 AC 3 on real Postgres: one fan-out run over 10,000 due profiles enqueues all of them in 20
 * batches of 500, one statement per batch, never one transaction per profile or per job. A second
 * run in the same hour adds nothing.
 */
import { type DataAccess, type Tx } from '@autopilot/db';
import {
  createTestDatabase,
  DATABASE_URL,
  type TestDatabase,
  loginDataAccess,
} from '@autopilot/db/testing';
import { afterAll, beforeAll, describe, expect, it as vitestIt } from 'vitest';
import { runMatchFanout } from './fanout.js';

import { originIt } from '@autopilot/observability/testing';

const it = originIt(vitestIt);
/** Counts the statements `fn` sends through each system transaction. */
function counting(data: DataAccess): {
  data: DataAccess;
  txs: () => number;
  statements: () => number;
} {
  let txs = 0;
  let statements = 0;
  const wrap = (tx: Tx): Tx =>
    new Proxy(tx, {
      get(target, prop, receiver) {
        const value: unknown = Reflect.get(target, prop, receiver);
        if (prop === 'execute' && typeof value === 'function')
          return (...args: unknown[]) => {
            statements += 1;
            return (value as (...a: unknown[]) => unknown).apply(target, args);
          };
        return value;
      },
    });
  const proxy = new Proxy(data, {
    get(target, prop, receiver) {
      const value: unknown = Reflect.get(target, prop, receiver);
      if (prop === 'withSystemTx' && typeof value === 'function')
        return (req: unknown, fn: (tx: Tx) => Promise<unknown>) => {
          txs += 1;
          return (value as (r: unknown, f: (tx: Tx) => Promise<unknown>) => Promise<unknown>).call(
            target,
            req,
            (tx: Tx) => fn(wrap(tx)),
          );
        };
      return value;
    },
  });
  return { data: proxy, txs: () => txs, statements: () => statements };
}

describe.skipIf(DATABASE_URL === undefined)('match fan-out at scale (T-705 AC 3)', () => {
  let tdb: TestDatabase;
  let data: DataAccess;

  beforeAll(async () => {
    tdb = await createTestDatabase();
    data = await loginDataAccess(tdb, 'worker', { max: 2 });
    await tdb.pool.query(
      `INSERT INTO users (workos_user_id, email, last_active_at)
       SELECT 'w_scale_' || g, 'scale' || g || '@x.test', now() FROM generate_series(1, 10000) g`,
    );
    await tdb.pool.query(
      `INSERT INTO profiles (user_id, name, match_requested_at)
       SELECT id, 'P', now() FROM users WHERE workos_user_id LIKE 'w_scale_%'`,
    );
  }, 120_000);
  afterAll(async () => {
    await data.close();
    await tdb.drop();
  });

  it('enqueues 10,000 profiles in 20 batches with one statement each', async () => {
    const c = counting(data);
    const first = await runMatchFanout({ data: c.data, userLimitMicros: 1_000_000 });
    expect(first).toEqual({ batches: 20, enqueued: 10_000, skippedInactive: 0, skippedBudget: 0 });
    expect(c.txs()).toBe(20);
    expect(c.statements()).toBe(20);
    const rows = await tdb.pool.query<{ n: number }>(
      "SELECT count(*)::int AS n FROM outbox WHERE topic = 'workflow.match_profile'",
    );
    expect(rows.rows[0]?.n).toBe(10_000);
    // Same hour: every profile is pending, so one call finds nothing and the run stops.
    const second = await runMatchFanout({ data: c.data, userLimitMicros: 1_000_000 });
    expect(second).toEqual({ batches: 1, enqueued: 0, skippedInactive: 0, skippedBudget: 0 });
  }, 120_000);

  it('stops before the next call once the run is aborted', async () => {
    const abort = new AbortController();
    abort.abort();
    const c = counting(data);
    expect(
      await runMatchFanout({ data: c.data, userLimitMicros: 1_000_000 }, { signal: abort.signal }),
    ).toEqual({ batches: 0, enqueued: 0, skippedInactive: 0, skippedBudget: 0 });
    expect(c.txs()).toBe(0);
  });
});
