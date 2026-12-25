import { NoActiveSpanError } from '@autopilot/observability';
import { withTestOrigin } from '@autopilot/observability/testing';
/** The gateway's Postgres ledger routes user rows to withUserTx and shared rows to the system scope. */
import type { DataAccess } from '@autopilot/db';
import { describe, expect, it } from 'vitest';
import { createDbLedger } from '../db-ledger.js';
import type { LedgerRow } from '../ledger.js';
import { USER_A } from './support.js';

function stubData() {
  const calls: { kind: 'user' | 'system'; arg: unknown }[] = [];
  const tx = {
    insert: () => ({ values: () => Promise.resolve() }),
    select: () => ({ from: () => ({ where: () => Promise.resolve([{ total: '1234' }]) }) }),
  };
  const data = {
    withUserTx: (userId: string, fn: (t: unknown) => Promise<unknown>) => {
      calls.push({ kind: 'user', arg: userId });
      return fn(tx);
    },
    withSystemTx: (req: unknown, fn: (t: unknown) => Promise<unknown>) => {
      calls.push({ kind: 'system', arg: req });
      return fn(tx);
    },
    close: () => Promise.resolve(),
  } as unknown as DataAccess;
  return { data, calls };
}

const base: LedgerRow = {
  userId: USER_A,
  route: 'extractRequirements',
  model: 'claude-sonnet-5-5',
  effort: 'low',
  inputTokens: 1,
  outputTokens: 1,
  costUsdMicros: 12,
  promptVersion: 'p@1',
  cacheHit: false,
  outcome: 'ok',
  traceId: 'a'.repeat(32),
};

describe('db ledger', () => {
  it('writes user rows in the user’s RLS transaction', async () => {
    const { data, calls } = stubData();
    await createDbLedger(data).record(base);
    expect(calls).toEqual([{ kind: 'user', arg: USER_A }]);
  });

  it('writes shared rows through llm_ledger_shared under the origin in scope', async () => {
    const { data, calls } = stubData();
    await withTestOrigin(() => createDbLedger(data).record({ ...base, userId: null }));
    expect(calls[0]?.kind).toBe('system');
    expect(calls[0]?.arg).toMatchObject({ scope: 'llm_ledger_shared' });
    expect((calls[0]?.arg as { trace: { traceId: string } }).trace.traceId).toMatch(
      /^[0-9a-f]{32}$/,
    );
  });

  it('writes no shared row when there is no origin (no invented trace id)', async () => {
    const { data, calls } = stubData();
    await expect(createDbLedger(data).record({ ...base, userId: null })).rejects.toThrow(
      NoActiveSpanError,
    );
    expect(calls).toEqual([]);
  });

  it('reads spend inside the user’s transaction', async () => {
    const { data, calls } = stubData();
    expect(await createDbLedger(data).userSpendSince(USER_A, new Date())).toBe(1234);
    expect(calls).toEqual([{ kind: 'user', arg: USER_A }]);
  });
});
