/**
 * Small TTL key-value store shared by every API task (D-23, ADR-0027: Valkey in production; memory
 * in tests and dev). Any store failure throws `KvUnavailableError`, which callers let propagate:
 * auth state is never guessed (fail closed, 503).
 */
export interface KvStore {
  get(key: string): Promise<string | null>;
  /** Sets only when absent; returns false if the key already exists. */
  setNx(key: string, value: string, ttlSeconds: number): Promise<boolean>;
  set(key: string, value: string, ttlSeconds: number): Promise<void>;
  delete(key: string): Promise<void>;
  /** Atomically increments and returns the new count; the TTL starts on first increment. */
  incr(key: string, ttlSeconds: number): Promise<number>;
  /** Atomically reads and deletes. */
  take(key: string): Promise<string | null>;
  /**
   * Fixed-window counter for rate limits: atomically increments and returns the count and the
   * milliseconds left in the window, which starts on the first hit.
   */
  hit(key: string, windowMs: number): Promise<{ count: number; ttlMs: number }>;
}

export type Clock = () => number;
