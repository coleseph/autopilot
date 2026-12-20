/** T-709: the memory store meets the shared contract; keys are hashed; the fallback math. */
import { describe, expect, it } from 'vitest';
import { KvUnavailableError, MemoryKv, STORED_KEY_RE, hashKeys } from '../src/auth/kv';
import type { KvStore } from '../src/auth/types';
import { FALLBACK_SHARE, kvRateLimitStore, strictCount } from '../src/routing/rate-limit-store';
import { describeKvContract } from './kv-contract';

describeKvContract('memory', () => {
  let t = 1_000_000;
  return {
    kv: new MemoryKv(() => t),
    wait: (ms) => {
      t += ms;
      return Promise.resolve();
    },
  };
});

const SECRET = 'k'.repeat(32);

/** Records every key the inner store is asked about. */
function recording(): { kv: KvStore; keys: string[] } {
  const inner = new MemoryKv();
  const keys: string[] = [];
  const kv = new Proxy(inner, {
    get(target, prop, receiver) {
      const f = Reflect.get(target, prop, receiver) as unknown;
      if (typeof f !== 'function') return f;
      return (k: string, ...rest: unknown[]) => {
        keys.push(k);
        return (f as (...a: unknown[]) => unknown).call(target, k, ...rest);
      };
    },
  });
  return { kv, keys };
}

describe('hashKeys (AC 5)', () => {
  it('stores no logical key: every stored key is ap: plus an HMAC', async () => {
    const r = recording();
    const kv = hashKeys(r.kv, SECRET);
    const userId = '0193d1c4-7a1e-7c2b-9d6a-6f1e2a3b4c5d';
    await kv.set(`deny:pair:${userId}`, '1', 60);
    await kv.setNx(`pair:${userId}`, '1', 60);
    await kv.incr(`fail:person@example.test`, 60);
    await kv.hit(`rl:POST /v1/x:u:${userId}`, 1_000);
    await kv.take(`pair:${userId}`);
    await kv.get(`deny:pair:${userId}`);
    await kv.delete(`deny:pair:${userId}`);
    expect(r.keys).toHaveLength(7);
    for (const k of r.keys) {
      expect(k).toMatch(STORED_KEY_RE);
      expect(k).not.toContain(userId);
      expect(k).not.toContain('example.test');
    }
    // The same logical key maps to the same stored key; different secrets do not collide.
    expect(r.keys[0]).toBe(r.keys[5]);
    const other = recording();
    await hashKeys(other.kv, 'z'.repeat(32)).get(`deny:pair:${userId}`);
    expect(other.keys[0]).not.toBe(r.keys[0]);
  });

  it('refuses a short secret', () => {
    expect(() => hashKeys(new MemoryKv(), 'short')).toThrow(/32 bytes/);
  });
});

/** A store whose every call fails as if the network were down. */
const down = (): KvStore => {
  const fail = () => Promise.reject(new KvUnavailableError());
  return { get: fail, setNx: fail, set: fail, delete: fail, incr: fail, take: fail, hit: fail };
};

type Res = { current: number; ttl: number };
function incr(store: { incr: (...a: never[]) => void }, k: string, max: number) {
  return new Promise<Res>((resolve, reject) => {
    (
      store.incr as (
        k: string,
        cb: (e: Error | null, r?: Res) => void,
        w: number,
        m: number,
      ) => void
    )(
      k,
      (e, r) => {
        if (e) reject(e);
        else resolve(r as Res);
      },
      60_000,
      max,
    );
  });
}
const routeInfo = (rateLimit: string) => ({
  routeInfo: { method: 'POST', url: '/v1/x', config: { autopilotContract: { rateLimit } } },
});

describe('rate limit store', () => {
  it('counts per route in the shared store', async () => {
    const kv = new MemoryKv();
    const Store = kvRateLimitStore(kv);
    const a = new Store().child(routeInfo('default'));
    const b = new Store().child({ routeInfo: { method: 'GET', url: '/v1/y' } });
    expect((await incr(a, 'u:1', 10)).current).toBe(1);
    expect((await incr(a, 'u:1', 10)).current).toBe(2);
    expect((await incr(b, 'u:1', 10)).current).toBe(1);
    // A second app on the same store shares the window (another API task).
    const a2 = new (kvRateLimitStore(kv))().child(routeInfo('default'));
    expect((await incr(a2, 'u:1', 10)).current).toBe(3);
  });

  it.each(['auth', 'llm'])('a %s route fails closed when the store is down (AC 4)', async (c) => {
    const errors: boolean[] = [];
    const Store = kvRateLimitStore(down(), { onStoreError: (e) => errors.push(e) });
    await expect(incr(new Store().child(routeInfo(c)), 'ip:1', 10)).rejects.toBeInstanceOf(
      KvUnavailableError,
    );
    expect(errors).toEqual([true]);
  });

  it('other routes fall back to a strict local limit when the store is down', async () => {
    const Store = kvRateLimitStore(down(), { now: () => 0 });
    const s = new Store().child(routeInfo('default'));
    const max = 20;
    const allowed = max / FALLBACK_SHARE;
    const seen: number[] = [];
    for (let i = 0; i < allowed + 2; i++) seen.push((await incr(s, 'u:1', max)).current);
    expect(seen.slice(0, allowed)).toEqual([1, 2, 3, 4, 5]);
    expect(seen.slice(allowed).every((c) => c > max)).toBe(true);
  });

  it('strictCount allows at least one request and denies past the share', () => {
    expect(strictCount(1, 1)).toBe(1);
    expect(strictCount(2, 1)).toBe(2);
    expect(strictCount(2, 3)).toBe(4);
    expect(strictCount(75, 300)).toBe(75);
    expect(strictCount(76, 300)).toBe(301);
  });
});
