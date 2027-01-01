/**
 * @fastify/rate-limit store over the shared KvStore (T-709). One fixed window per route and caller
 * key, counted in the store every API task shares, so a limit of N holds at N however many tasks
 * run. The caller key (`u:<user id>` or `ip:<address>`) reaches the store only as an HMAC.
 *
 * When the store fails: a route of the `auth` rate class gets the error, so the
 * request ends in 503 and nothing is granted; any other route falls back to a strict local limit
 * of a quarter of its normal limit per task, so an outage degrades service instead of opening it.
 */
import { KvUnavailableError, type KvStore } from '@autopilot/kv';

type Result = { current: number; ttl: number };
type Callback = (err: Error | null, res?: Result) => void;

/**
 * Rate classes that answer 503 when the shared store is down (T-709, watchdog review on #251).
 * `session` (T-801, `auth.me`) is deliberately not here: the principal is already authenticated before
 * the limiter runs, so failing closed would answer 503 to a signed-in person on every page render
 * during a store outage and recreate the sign-out bug. It falls back to the local share instead.
 */
export const FAIL_CLOSED_CLASSES: ReadonlySet<string> = new Set([
  'auth',
  'llm',
  // T-863 D9: without the shared store there is no visitor to serve either.
  'start',
  'start_message',
  'start_clear',
  // T-965 D12: employer sign-in, organisation creation and invitations are the fake-employer abuse
  // surface, so a store outage refuses them rather than letting each task allow its own share.
  'employer_auth',
  'employer_org',
  'employer_invite',
  // T-968 review condition 5: publishing reaches candidates, so an outage refuses it.
  'employer_publish',
]);

/** What `child` reads from the merged per-route options: the route and its contract's class. */
function routeOf(params: unknown): { scope: string; failClosed: boolean } {
  const info = (params as { routeInfo?: unknown } | null | undefined)?.routeInfo as
    | {
        method?: string | string[];
        url?: string;
        config?: { autopilotContract?: { rateLimit?: string } };
      }
    | undefined;
  const m = Array.isArray(info?.method) ? info.method.join(',') : (info?.method ?? '');
  return {
    scope: `rl:${m} ${info?.url ?? ''}`,
    // Auth routes never run on a guess, and model-spend routes are the cost-abuse surface (N tasks
    // times a local share could exceed the budget the limit protects): a store outage is a 503.
    failClosed: FAIL_CLOSED_CLASSES.has(info?.config?.autopilotContract?.rateLimit ?? ''),
  };
}

/** During an outage a fail-open route allows this share of its limit, per task. */
export const FALLBACK_SHARE = 4;

/** Local fixed windows for the outage fallback; bounded, oldest entries dropped first. */
class LocalWindows {
  private readonly windows = new Map<string, { count: number; ends: number }>();
  constructor(
    private readonly now: () => number,
    private readonly cap = 10_000,
  ) {}

  hit(key: string, windowMs: number): { count: number; ttlMs: number } {
    const now = this.now();
    const w = this.windows.get(key);
    if (w && w.ends > now) {
      w.count += 1;
      return { count: w.count, ttlMs: w.ends - now };
    }
    if (this.windows.size >= this.cap) {
      const oldest = this.windows.keys().next().value;
      if (oldest !== undefined) this.windows.delete(oldest);
    }
    this.windows.delete(key);
    this.windows.set(key, { count: 1, ends: now + windowMs });
    return { count: 1, ttlMs: windowMs };
  }
}

/** Maps a local count onto the route's `max`, so the plugin denies past `max / FALLBACK_SHARE`. */
export function strictCount(localCount: number, max: number): number {
  const allowed = Math.max(1, Math.floor(max / FALLBACK_SHARE));
  return localCount <= allowed ? localCount : max + (localCount - allowed);
}

export interface KvRateLimitOptions {
  readonly now?: () => number;
  /** Told once per failed store call (no key, no caller); the app logs and counts it. */
  readonly onStoreError?: (failClosed: boolean) => void;
}

/** A store class for `@fastify/rate-limit`'s `store` option, bound to one KvStore. */
export function kvRateLimitStore(kv: KvStore, opts: KvRateLimitOptions = {}) {
  const now = opts.now ?? Date.now;
  const local = new LocalWindows(now);

  return class KvRateLimitStore {
    private readonly scope: string;
    private readonly failClosed: boolean;

    constructor(params?: unknown) {
      const r = routeOf(params);
      this.scope = r.scope;
      this.failClosed = r.failClosed;
    }

    child(params: unknown): KvRateLimitStore {
      return new KvRateLimitStore(params);
    }

    incr(key: string, cb: Callback, timeWindow: number, max: number): void {
      const k = `${this.scope}:${key}`;
      kv.hit(k, timeWindow).then(
        (r) => {
          cb(null, { current: r.count, ttl: r.ttlMs });
        },
        (err: unknown) => {
          if (!(err instanceof KvUnavailableError)) {
            cb(err instanceof Error ? err : new Error('rate limit store failed'));
            return;
          }
          opts.onStoreError?.(this.failClosed);
          if (this.failClosed) {
            cb(err);
            return;
          }
          const r = local.hit(k, timeWindow);
          cb(null, { current: strictCount(r.count, max), ttl: r.ttlMs });
        },
      );
    }
  };
}
