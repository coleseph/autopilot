/**
 * The query cache (T-912 D4, D5). In memory only: it has no persister and imports no storage
 * module (T-911 R1), so a cold start fetches again. It is cleared on sign-out, when the app lock
 * engages, and when the signed-in user changes.
 */
export const STALE_AFTER_MS = 30_000;

export interface CacheEntry {
  readonly value: unknown;
  readonly fetchedAt: number;
}

export interface QueryClientOptions {
  readonly now?: () => number;
  readonly staleAfterMs?: number;
}

export class QueryClient {
  private readonly entries = new Map<string, CacheEntry>();
  private readonly listeners = new Set<() => void>();
  private readonly now: () => number;
  private readonly staleAfterMs: number;
  private user: string | null = null;
  private noResponse = false;
  private version = 0;

  constructor(options: QueryClientOptions = {}) {
    this.now = options.now ?? Date.now;
    this.staleAfterMs = options.staleAfterMs ?? STALE_AFTER_MS;
  }

  get(key: string): CacheEntry | undefined {
    return this.entries.get(key);
  }

  set(key: string, value: unknown): void {
    this.entries.set(key, { value, fetchedAt: this.now() });
    this.emit();
  }

  /** True when a background refetch is due: older than the staleness window. */
  isStale(entry: CacheEntry): boolean {
    return this.now() - entry.fetchedAt >= this.staleAfterMs;
  }

  /** Drops every entry. Sign-out and the app lock call this (T-910 section 5, T-911 R10). */
  clear(): void {
    this.entries.clear();
    this.noResponse = false;
    this.emit();
  }

  /**
   * Tells the cache who is signed in. A different user clears everything, so one person's data is
   * never shown to the next on a shared phone. The first call after a clear just records the user.
   */
  bindUser(userId: string | null): void {
    if (userId === this.user) return;
    this.user = userId;
    this.clear();
  }

  /** Only a call that got no response at all marks the app offline (design section 5, point 2). */
  markNoResponse(): void {
    if (this.noResponse) return;
    this.noResponse = true;
    this.emit();
  }

  /** Any answer from the server, even an error, clears it. */
  markResponded(): void {
    if (!this.noResponse) return;
    this.noResponse = false;
    this.emit();
  }

  isOffline(): boolean {
    return this.noResponse;
  }

  /** For `useSyncExternalStore`: changes whenever an entry or the offline flag changes. */
  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  snapshot = (): number => this.version;

  private emit(): void {
    this.version += 1;
    for (const l of this.listeners) l();
  }
}
