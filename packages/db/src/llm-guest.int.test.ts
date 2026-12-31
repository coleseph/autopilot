/**
 * T-863 AC 3 on real Postgres, as the deployed logins: the visitors' pot has one reserved name. Only
 * the API's system role under `llm_guest` can use it, that scope can use no other name, and neither
 * side can close the other's hold.
 */
import { randomUUID } from 'node:crypto';
import { testTraceOrigin } from '@autopilot/contracts/testing';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  createTestDatabase,
  DATABASE_URL,
  loginDataAccess,
  type TestDatabase,
} from './__tests__/db.js';
import type { DataAccessHandle } from './access.js';
import {
  closeGuestBudget,
  releaseBudget,
  reserveGuestBudget,
  reserveSharedBudget,
  settleBudget,
} from './llm-budget.js';
import type { Tx } from './tx.js';

const DENIED = '42501';
const codeOf = (p: Promise<unknown>) =>
  p.then(
    () => 'ok',
    (e: unknown) => {
      for (let x = e; x !== null && typeof x === 'object'; x = (x as { cause?: unknown }).cause)
        if (typeof (x as { code?: unknown }).code === 'string') return (x as { code: string }).code;
      return String(e);
    },
  );

describe.skipIf(DATABASE_URL === undefined)('T-863 the visitors’ pot in the database', () => {
  let tdb: TestDatabase;
  let api: DataAccessHandle;
  let worker: DataAccessHandle;
  const user = randomUUID();
  type Scope = 'llm_guest' | 'llm_ledger_shared';
  const run = <T>(data: DataAccessHandle, scope: Scope, fn: (tx: Tx) => Promise<T>) =>
    data.withSystemTx({ scope, reason: 'test', trace: testTraceOrigin() }, fn);
  const spent = async () =>
    (
      await tdb.pool.query<{ route: string; n: number }>(
        'SELECT route, spent_micros::int AS n FROM llm_spend_days WHERE user_id IS NULL ORDER BY 1',
      )
    ).rows;

  beforeAll(async () => {
    tdb = await createTestDatabase();
    api = await loginDataAccess(tdb, 'app', { max: 2 });
    worker = await loginDataAccess(tdb, 'worker', { max: 2 });
    await tdb.pool.query(
      "INSERT INTO users (id, workos_user_id, email) VALUES ($1, 'w', 'a@x.test')",
      [user],
    );
  });
  afterAll(async () => {
    await api.close();
    await worker.close();
    await tdb.drop();
  });

  it('T-863 AC 3: only the visitors’ scope of the API may use the name, and it may use no other', async () => {
    const guest = sql`SELECT * FROM llm_budget_reserve_guest(1, 100)`;
    expect(await codeOf(run(api, 'llm_guest', (tx) => tx.execute(guest)))).toBe('ok');
    expect(await codeOf(run(worker, 'llm_guest', (tx) => tx.execute(guest)))).toBe(DENIED);
    expect(await codeOf(api.withUserTx(user, (tx) => tx.execute(guest)))).toBe(DENIED);
    const byUser = sql`SELECT * FROM llm_budget_reserve('guest_all', 1, 100, 100)`;
    expect(await codeOf(api.withUserTx(user, (tx) => tx.execute(byUser)))).toBe(DENIED);
    const request = { route: 'guest_all', worstMicros: 1, routeLimitMicros: 100 };
    const shared = (batch: object) =>
      codeOf(
        run(worker, 'llm_ledger_shared', (tx) => reserveSharedBudget(tx, { ...request, ...batch })),
      );
    expect(await shared({})).toBe(DENIED);
    expect(await shared({ batchHoldSeconds: 3600 })).toBe(DENIED);
  });

  it('T-863 AC 3: each side closes only its own holds, and a visitor’s cost lands on the pot', async () => {
    const mine = await run(api, 'llm_guest', (tx) =>
      reserveGuestBudget(tx, { worstMicros: 10, limitMicros: 100 }),
    );
    const theirs = await run(worker, 'llm_ledger_shared', (tx) =>
      reserveSharedBudget(tx, {
        route: 'extractKnockouts',
        worstMicros: 10,
        routeLimitMicros: 100,
      }),
    );
    if (!mine.ok || !theirs.ok) throw new Error('no hold');
    const none = 'no open reservation';
    const reservationId = mine.reservationId;
    await expect(
      run(worker, 'llm_ledger_shared', (tx) =>
        settleBudget(tx, { reservationId, actualMicros: 1, shared: true }),
      ),
    ).rejects.toThrow(none);
    await expect(
      run(worker, 'llm_ledger_shared', (tx) => releaseBudget(tx, { reservationId, shared: true })),
    ).rejects.toThrow(none);
    for (const actualMicros of [null, 1])
      await expect(
        run(api, 'llm_guest', (tx) =>
          closeGuestBudget(tx, { reservationId: theirs.reservationId, actualMicros }),
        ),
      ).rejects.toThrow(none);
    await run(api, 'llm_guest', (tx) => closeGuestBudget(tx, { reservationId, actualMicros: 7 }));
    await run(worker, 'llm_ledger_shared', (tx) =>
      settleBudget(tx, { reservationId: theirs.reservationId, actualMicros: 5, shared: true }),
    );
    expect(await spent()).toEqual([
      { route: 'extractKnockouts', n: 5 },
      { route: 'guest_all', n: 7 },
    ]);
  });
});
