/** llm_calls repository (T-106): user rows under RLS, shared rows via llm_ledger_shared. */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Database } from './client.js';
import { insertLlmCall, sumLlmCostSince, type LlmCallInsert } from './llm-ledger.js';
import { withSystemTx, withUserTx } from './tx.js';
import {
  createTestDatabase,
  DATABASE_URL,
  type TestDatabase,
  loginDatabase,
} from './__tests__/db.js';

import { testTraceOrigin } from '@autopilot/contracts/testing';
function row(userId: string | null, cost: number): LlmCallInsert {
  return {
    userId,
    route: 'extractRequirements',
    model: 'claude-sonnet-5-5',
    effort: 'low',
    inputTokens: 100,
    outputTokens: 10,
    costUsdMicros: cost,
    promptVersion: 'extract-requirements@abc',
    cacheHit: false,
    outcome: 'ok',
    traceId: testTraceOrigin().traceId,
  };
}

describe.skipIf(DATABASE_URL === undefined)('llm_calls ledger repository', () => {
  let tdb: TestDatabase;
  let db: Database;
  // System scopes run on the worker login: the app login cannot SET ROLE autopilot_worker.
  let wdb: Database;
  const a = randomUUID();
  const b = randomUUID();
  const since = new Date(Date.now() - 60_000);

  beforeAll(async () => {
    tdb = await createTestDatabase();
    db = await loginDatabase(tdb, 'app');
    wdb = await loginDatabase(tdb, 'worker');
    for (const [id, n] of [
      [a, 'a'],
      [b, 'b'],
    ] as const) {
      await tdb.pool.query('INSERT INTO users (id, workos_user_id, email) VALUES ($1, $2, $3)', [
        id,
        `w_${n}`,
        `${n}@x.test`,
      ]);
    }
  });

  afterAll(async () => {
    await tdb.drop();
  });

  it('sums only the calling user’s spend', async () => {
    await withUserTx(db, a, (tx) => insertLlmCall(tx, row(a, 1_500)));
    await withUserTx(db, a, (tx) => insertLlmCall(tx, row(a, 500)));
    await withUserTx(db, b, (tx) => insertLlmCall(tx, row(b, 9_000)));
    expect(await withUserTx(db, a, (tx) => sumLlmCostSince(tx, a, since))).toBe(2_000);
    expect(await withUserTx(db, b, (tx) => sumLlmCostSince(tx, b, since))).toBe(9_000);
  });

  it('RLS hides another user’s rows even when asked for them', async () => {
    expect(await withUserTx(db, a, (tx) => sumLlmCostSince(tx, b, since))).toBe(0);
  });

  it('refuses a user row written for someone else', async () => {
    await expect(withUserTx(db, a, (tx) => insertLlmCall(tx, row(b, 1)))).rejects.toThrow();
  });

  it('writes shared (user-less) rows through the llm_ledger_shared scope', async () => {
    await withSystemTx(
      wdb,
      { scope: 'llm_ledger_shared', reason: 'test shared row', trace: testTraceOrigin() },
      (tx) => insertLlmCall(tx, row(null, 700)),
    );
    const { rows } = await tdb.pool.query<{ n: string }>(
      'SELECT count(*) AS n FROM llm_calls WHERE user_id IS NULL',
    );
    expect(Number(rows[0]?.n)).toBe(1);
  });

  it('ignores rows older than the window', async () => {
    const future = new Date(Date.now() + 60_000);
    expect(await withUserTx(db, a, (tx) => sumLlmCostSince(tx, a, future))).toBe(0);
  });
});
