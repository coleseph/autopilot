/**
 * The workers' crawl budget store (T-703 part 2b, T-714, ADR-0027). The worker composition is
 * synchronous, but an IAM connection needs its first token before it connects, so the store is a
 * promise: every call waits for it. A failed connect makes every call throw, which the shared host
 * limiter turns into `crawl.budget_unavailable` and no fetch (fail closed, never a local budget).
 */
import type { KvStore } from '@autopilot/kv';
import type { HostBudgetStore } from '@autopilot/sources';

export interface CrawlStore {
  readonly store: HostBudgetStore;
  close(): Promise<void>;
}

export function deferredCrawlStore(
  connect: Promise<{ kv: KvStore; close: () => Promise<void> }>,
): CrawlStore {
  // Keep a rejection from going unhandled before the first call; each call still sees it.
  connect.catch(() => undefined);
  const kv = () => connect.then((c) => c.kv);
  return {
    store: {
      hit: async (key, windowMs) => (await kv()).hit(key, windowMs),
      get: async (key) => (await kv()).get(key),
      set: async (key, value, ttlSeconds) => {
        await (await kv()).set(key, value, ttlSeconds);
      },
    },
    close: async () => {
      const c = await connect.catch(() => undefined);
      await c?.close();
    },
  };
}
