/**
 * Response cache (doc 04 section 8, TM-LLM-05). Keys are hashes of (route, prompt hash, model,
 * effort, max tokens, canonical input) plus a scope: `shared` for routes whose inputs are all
 * S0, otherwise the user id. A per-user entry can never be read by another user.
 */
export interface ResponseCache {
  get(key: string): Promise<unknown>;
  /** `route` names the route the entry belongs to (stored with shared entries). */
  set(key: string, value: unknown, meta?: { readonly route: string }): Promise<void>;
}

export function cacheKey(fixtureKey: string, scope: 'shared' | { userId: string }): string {
  return typeof scope === 'string' ? `shared:${fixtureKey}` : `user:${scope.userId}:${fixtureKey}`;
}

/** Bounded in-process LRU. Production uses a shared store behind the same interface. */
export function createMemoryCache(maxEntries = 5_000): ResponseCache {
  const map = new Map<string, unknown>();
  return {
    get(key) {
      if (!map.has(key)) return Promise.resolve(undefined);
      const value = map.get(key);
      map.delete(key);
      map.set(key, value);
      return Promise.resolve(value);
    },
    set(key, value) {
      map.delete(key);
      map.set(key, value);
      while (map.size > maxEntries) {
        const oldest = map.keys().next().value;
        if (oldest === undefined) break;
        map.delete(oldest);
      }
      return Promise.resolve();
    },
  };
}
