/** T-805 3b: each slot call runs under its own `worker_slots` system origin, never an invented id. */
import type { DataAccess } from '@autopilot/db';
import { describe, expect, it } from 'vitest';
import { dbSlotStore } from './slots.js';

interface Seen {
  scope: string;
  reason: string;
  traceId: string;
  kind: string;
}

function fakeData(): { data: DataAccess; seen: Seen[] } {
  const seen: Seen[] = [];
  const record = (kind: string, req: unknown): void => {
    const r = req as { scope: string; reason: string; trace: { traceId: string; kind: string } };
    seen.push({ scope: r.scope, reason: r.reason, traceId: r.trace.traceId, kind: r.trace.kind });
  };
  const data = {
    withSystemTx: (req: unknown) => {
      record('tx', req);
      return Promise.resolve(undefined);
    },
    withSystemTxIfAny: (req: unknown, _fn: unknown, count: (r: unknown) => number) => {
      record('any', req);
      // Both sides of the callers' count functions: a renewed lease or a claimed slot, and neither.
      count(true);
      count(false);
      count(undefined);
      return Promise.resolve(undefined);
    },
  } as unknown as DataAccess;
  return { data, seen };
}

describe('dbSlotStore origins (T-805)', () => {
  it('runs every call under a fresh system origin with the worker_slots scope', async () => {
    const { data, seen } = fakeData();
    const store = dbSlotStore(data, { role: 'general', holder: 'h', maxSlots: 2 });
    const lease = { slot: 1, holder: 'h', epoch: 1 } as never;
    await store.acquire();
    await store.renew(lease);
    await store.release(lease);
    await store.claimOrphan();
    await store.finishSweep(lease);
    expect(seen.map((s) => s.reason)).toEqual([
      'worker slot acquire',
      'worker slot renew',
      'worker slot release',
      'worker slot sweep',
      'worker slot sweep finish',
    ]);
    for (const s of seen) {
      expect(s.scope).toBe('worker_slots');
      expect(s.kind).toBe('system');
      expect(s.traceId).toMatch(/^[0-9a-f]{32}$/);
    }
    expect(new Set(seen.map((s) => s.traceId)).size).toBe(5);
  });
});
