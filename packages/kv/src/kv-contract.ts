/**
 * The KvStore contract (T-709), run against MemoryKv (unit) and the real Valkey store
 * (integration). Both must agree on atomicity, single use and TTLs, or a test that passes on the
 * memory store would hide a production bug.
 */
import { describe, expect, it } from 'vitest';
import type { KvStore } from './types';

export interface KvUnderTest {
  readonly kv: KvStore;
  /** Lets at least `ms` pass for the store's TTLs (moves a clock, or sleeps). */
  readonly wait: (ms: number) => Promise<void>;
}

let n = 0;
const key = (name: string) => `contract:${name}:${String(Date.now())}:${String(++n)}`;
const all = <T>(count: number, f: () => Promise<T>) =>
  Promise.all(Array.from({ length: count }, f));

export function describeKvContract(name: string, make: () => KvUnderTest): void {
  describe(`KvStore contract: ${name}`, () => {
    it('reads what it wrote, null when absent or deleted', async () => {
      const { kv } = make();
      const k = key('rw');
      expect(await kv.get(k)).toBeNull();
      await kv.set(k, 'v1', 60);
      expect(await kv.get(k)).toBe('v1');
      await kv.set(k, 'v2', 60);
      expect(await kv.get(k)).toBe('v2');
      await kv.delete(k);
      expect(await kv.get(k)).toBeNull();
      await kv.delete(k);
    });

    it('setNx wins exactly once, even when raced', async () => {
      const { kv } = make();
      const k = key('nx');
      const wins = await all(20, () => kv.setNx(k, 'x', 60));
      expect(wins.filter(Boolean)).toHaveLength(1);
      expect(await kv.setNx(k, 'y', 60)).toBe(false);
      expect(await kv.get(k)).toBe('x');
    });

    it('take returns the value to exactly one caller, even when raced', async () => {
      const { kv } = make();
      const k = key('take');
      await kv.set(k, 'code', 60);
      const got = await all(20, () => kv.take(k));
      expect(got.filter((v) => v !== null)).toEqual(['code']);
      expect(await kv.get(k)).toBeNull();
      expect(await kv.take(k)).toBeNull();
    });

    it('incr counts every call once, even when raced', async () => {
      const { kv } = make();
      const k = key('incr');
      const counts = await all(50, () => kv.incr(k, 60));
      expect([...counts].sort((a, b) => a - b)).toEqual(
        Array.from({ length: 50 }, (_, i) => i + 1),
      );
    });

    it('hit counts in one window and reports the time left in it', async () => {
      const { kv } = make();
      const k = key('hit');
      const hits = await all(10, () => kv.hit(k, 60_000));
      expect(hits.map((h) => h.count).sort((a, b) => a - b)).toEqual(
        Array.from({ length: 10 }, (_, i) => i + 1),
      );
      for (const h of hits) {
        expect(h.ttlMs).toBeGreaterThan(55_000);
        expect(h.ttlMs).toBeLessThanOrEqual(60_000);
      }
    });

    it('touch starts the TTL again, and does not bring back a deleted key', async () => {
      const t = make();
      const [k, other] = [key('touch'), key('untouched')];
      await t.kv.set(k, 'v', 2);
      await t.kv.set(other, 'v', 2);
      await t.wait(1_200);
      expect(await t.kv.touch(k, 2)).toBe(true);
      await t.wait(1_200);
      expect(await t.kv.get(k)).toBe('v');
      expect(await t.kv.get(other)).toBeNull();
      await t.kv.delete(k);
      expect(await t.kv.touch(k, 60)).toBe(false);
      expect(await t.kv.get(k)).toBeNull();
    });

    it('claimMembers keeps a set at its limit, knows its members, and restarts after the window', async () => {
      const t = make();
      const k = key('claim');
      expect(await t.kv.claimMembers(k, ['a', 'b'], 3, 1_000)).toEqual(['a', 'b']);
      // b is known, c still fits, d does not.
      expect(await t.kv.claimMembers(k, ['d-late', 'b'], 2, 1_000)).toEqual(['b']);
      expect(await t.kv.claimMembers(k, ['b', 'c', 'd'], 3, 1_000)).toEqual(['b', 'c']);
      expect(await t.kv.claimMembers(k, [], 3, 1_000)).toEqual([]);
      const raced = key('claim-race');
      const got = await all(20, () =>
        t.kv.claimMembers(raced, [`m${String((n += 1))}`], 5, 60_000),
      );
      expect(got.flat()).toHaveLength(5);
      await t.wait(1_200);
      expect(await t.kv.claimMembers(k, ['d'], 3, 1_000)).toEqual(['d']);
    });

    it('values, counters and windows expire; a counter restarts after its window', async () => {
      const t = make();
      const [v, c, w] = [key('ttl-v'), key('ttl-c'), key('ttl-w')];
      await t.kv.set(v, 'gone', 1);
      expect(await t.kv.setNx(key('ttl-nx'), 'x', 1)).toBe(true);
      expect(await t.kv.incr(c, 1)).toBe(1);
      expect(await t.kv.incr(c, 1)).toBe(2);
      expect((await t.kv.hit(w, 1_000)).count).toBe(1);
      await t.wait(1_200);
      expect(await t.kv.get(v)).toBeNull();
      expect(await t.kv.incr(c, 1)).toBe(1);
      expect(await t.kv.hit(w, 1_000)).toMatchObject({ count: 1 });
    });
  });
}
