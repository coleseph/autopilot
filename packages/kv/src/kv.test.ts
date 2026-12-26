/** T-709: the memory store meets the shared contract; keys are hashed. */
import { describe, expect, it } from 'vitest';
import {
  CRAWL_KEY_PREFIX,
  EMPLOYER_KEY_PREFIX,
  MemoryKv,
  STORED_CRAWL_KEY_RE,
  STORED_KEY_RE,
  hashKeys,
} from './kv';
import { describeKvContract } from './kv-contract';
import type { KvStore } from './types';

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

  it('T-714: the crawl prefix keeps crawl keys apart from auth keys', async () => {
    const r = recording();
    const kv = hashKeys(r.kv, SECRET, CRAWL_KEY_PREFIX);
    await kv.hit('s:boards-api.greenhouse.io:1', 1_000);
    await kv.set('pause:boards-api.greenhouse.io', '1', 1);
    expect(r.keys.every((k) => STORED_CRAWL_KEY_RE.test(k))).toBe(true);
    expect(r.keys.some((k) => STORED_KEY_RE.test(k))).toBe(false);
    expect(r.keys.join(' ')).not.toContain('greenhouse');
  });

  it('T-965 AC 2: the employer prefix keeps employer keys apart from candidate keys', async () => {
    const r = recording();
    const kv = hashKeys(r.kv, SECRET, EMPLOYER_KEY_PREFIX);
    await kv.hit('rl:employer_auth:203.0.113.7', 60_000);
    expect(r.keys.every((k) => /^emp:[A-Za-z0-9_-]{43}$/.test(k))).toBe(true);
    expect(r.keys.some((k) => STORED_KEY_RE.test(k) || STORED_CRAWL_KEY_RE.test(k))).toBe(false);
  });

  it('T-714: refuses a prefix that is not lowercase letters and a colon', () => {
    expect(() => hashKeys(new MemoryKv(), SECRET, 'ap:*')).toThrow(/prefix/);
    expect(() => hashKeys(new MemoryKv(), SECRET, '')).toThrow(/prefix/);
  });

  it('refuses a short secret', () => {
    expect(() => hashKeys(new MemoryKv(), 'short')).toThrow(/32 bytes/);
  });
});
