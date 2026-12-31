import { createHmac } from 'node:crypto';
import { AppError } from '@autopilot/contracts';
import type { Clock, KvStore } from './types.js';

/**
 * The shared store could not be reached or did not answer in time (T-709). It is an `unavailable`
 * AppError, so a request that needed auth state or a fail-closed rate limit ends in 503 and
 * nothing is granted. Carries no key, value or store address.
 */
export class KvUnavailableError extends AppError {
  constructor() {
    super('unavailable', 'Temporarily unavailable');
    this.name = 'KvUnavailableError';
  }
}

/** In-memory KvStore for tests and local dev. Production uses the shared Valkey store. */
export class MemoryKv implements KvStore {
  private readonly data = new Map<string, { value: string; expires: number }>();
  constructor(private readonly now: Clock = Date.now) {}

  private live(key: string): { value: string; expires: number } | undefined {
    const hit = this.data.get(key);
    if (hit && hit.expires <= this.now()) {
      this.data.delete(key);
      return undefined;
    }
    return hit;
  }

  get(key: string): Promise<string | null> {
    return Promise.resolve(this.live(key)?.value ?? null);
  }

  setNx(key: string, value: string, ttlSeconds: number): Promise<boolean> {
    if (this.live(key)) return Promise.resolve(false);
    this.data.set(key, { value, expires: this.now() + ttlSeconds * 1000 });
    return Promise.resolve(true);
  }

  set(key: string, value: string, ttlSeconds: number): Promise<void> {
    this.data.set(key, { value, expires: this.now() + ttlSeconds * 1000 });
    return Promise.resolve();
  }

  delete(key: string): Promise<void> {
    this.data.delete(key);
    return Promise.resolve();
  }

  incr(key: string, ttlSeconds: number): Promise<number> {
    return this.hit(key, ttlSeconds * 1000).then((r) => r.count);
  }

  take(key: string): Promise<string | null> {
    const hit = this.live(key);
    this.data.delete(key);
    return Promise.resolve(hit?.value ?? null);
  }

  hit(key: string, windowMs: number): Promise<{ count: number; ttlMs: number }> {
    const now = this.now();
    const live = this.live(key);
    const count = live ? Number(live.value) + 1 : 1;
    const expires = live ? live.expires : now + windowMs;
    this.data.set(key, { value: String(count), expires });
    return Promise.resolve({ count, ttlMs: expires - now });
  }

  touch(key: string, ttlSeconds: number): Promise<boolean> {
    const live = this.live(key);
    if (live) live.expires = this.now() + ttlSeconds * 1000;
    return Promise.resolve(live !== undefined);
  }

  claimMembers(
    key: string,
    members: readonly string[],
    max: number,
    windowMs: number,
  ): Promise<string[]> {
    const live = this.live(key);
    const set = new Set(live ? (JSON.parse(live.value) as string[]) : []);
    const mine = members.filter((m) => {
      if (!set.has(m) && set.size < max) set.add(m);
      return set.has(m);
    });
    const expires = live ? live.expires : this.now() + windowMs;
    if (set.size > 0) this.data.set(key, { value: JSON.stringify([...set]), expires });
    return Promise.resolve(mine);
  }
}

/** Keys of the shared store: a fixed prefix and an HMAC of the logical key (T-709 AC 5). */
export const STORED_KEY_RE = /^ap:[A-Za-z0-9_-]{43}$/;

/** T-714: the workers' crawl budget keys. The workers' cache user may touch only `crawl:*`. */
export const CRAWL_KEY_PREFIX = 'crawl:';
/** Keys of the crawl budget: `crawl:` and an HMAC of the logical key. */
export const STORED_CRAWL_KEY_RE = /^crawl:[A-Za-z0-9_-]{43}$/;

/** T-965: the employer API's rate limits. Its cache user may touch only `emp:*`, never `ap:*`. */
export const EMPLOYER_KEY_PREFIX = 'emp:';

/**
 * Wraps a store so every key it sees is `prefix` + HMAC-SHA256(secret, logical key), base64url. A
 * logical key may name a user, a pairing or a hashed code; none of that reaches the store, and
 * keys of different callers never collide. The secret is at least 32 bytes. The prefix is `ap:`
 * for the API's auth state; T-714's crawl budget uses `crawl:` with its own secret, so the cache's
 * per-role ACLs can keep the two apart.
 */
export function hashKeys(inner: KvStore, secret: string | Buffer, prefix = 'ap:'): KvStore {
  if (Buffer.byteLength(secret) < 32) throw new Error('kv key secret must be at least 32 bytes');
  if (!/^[a-z]+:$/.test(prefix))
    throw new Error('kv key prefix must be lowercase letters and a colon');
  const k = (key: string) =>
    `${prefix}${createHmac('sha256', secret).update(key).digest('base64url')}`;
  return {
    get: (key) => inner.get(k(key)),
    setNx: (key, value, ttl) => inner.setNx(k(key), value, ttl),
    set: (key, value, ttl) => inner.set(k(key), value, ttl),
    delete: (key) => inner.delete(k(key)),
    incr: (key, ttl) => inner.incr(k(key), ttl),
    take: (key) => inner.take(k(key)),
    hit: (key, windowMs) => inner.hit(k(key), windowMs),
    touch: (key, ttl) => inner.touch(k(key), ttl),
    claimMembers: (key, members, max, windowMs) =>
      inner.claimMembers(k(key), members, max, windowMs),
  };
}
