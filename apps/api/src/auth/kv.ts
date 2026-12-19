import type { Clock, KvStore } from './types.js';

/** In-memory KvStore for tests and local dev. Production uses the shared rate-limit store. */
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
    const hit = this.live(key);
    const next = hit ? Number(hit.value) + 1 : 1;
    this.data.set(key, {
      value: String(next),
      expires: hit ? hit.expires : this.now() + ttlSeconds * 1000,
    });
    return Promise.resolve(next);
  }

  take(key: string): Promise<string | null> {
    const hit = this.live(key);
    this.data.delete(key);
    return Promise.resolve(hit?.value ?? null);
  }
}
