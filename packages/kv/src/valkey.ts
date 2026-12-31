/**
 * The shared KvStore on Valkey (T-709, D-23, ADR-0027): ElastiCache Serverless for Valkey in the
 * private subnets, TLS, IAM auth. Every API task reads and writes the same pairing codes, deny
 * lists, lockout counters and rate-limit windows.
 *
 * Fail closed: a command is never retried and has a 500 ms deadline (queued while the client
 * reconnects included), so an unreachable store surfaces within that time as `KvUnavailableError`
 * (503) instead of a guess. The client reconnects in the background. Every script touches one key, so the store
 * works on a cluster-mode endpoint too. Keys are hashed by `hashKeys` before they reach here.
 */
import { Redis, type RedisOptions } from 'ioredis';
import { KvUnavailableError, hashKeys } from './kv.js';
import type { KvStore } from './types.js';

/** The commands this store uses, so tests can stand a fake in for the client. */
export type ValkeyClient = Pick<Redis, 'get' | 'set' | 'del' | 'getdel' | 'pexpire' | 'eval'>;

/** Command deadline: well under the API's 30 s request timeout, far above Valkey's sub-ms p99. */
export const KV_COMMAND_TIMEOUT_MS = 500;

/** INCR, and start the TTL when the key is new or (defensively) has none. Returns the count. */
const INCR = `
local n = redis.call('INCR', KEYS[1])
if n == 1 or redis.call('PTTL', KEYS[1]) < 0 then redis.call('EXPIRE', KEYS[1], ARGV[1]) end
return n`;

/** Fixed window: INCR, PEXPIRE on the first hit, and return {count, ms left}. */
const HIT = `
local n = redis.call('INCR', KEYS[1])
local ttl = redis.call('PTTL', KEYS[1])
if n == 1 or ttl < 0 then
  redis.call('PEXPIRE', KEYS[1], ARGV[1])
  ttl = tonumber(ARGV[1])
end
return {n, ttl}`;

/** ARGV: max, window ms, members. Adds what still fits; returns the members now in the set. */
const CLAIM = `
local n = redis.call('SCARD', KEYS[1])
local out = {}
for i = 3, #ARGV do
  if redis.call('SISMEMBER', KEYS[1], ARGV[i]) == 1 then
    out[#out + 1] = ARGV[i]
  elseif n < tonumber(ARGV[1]) then
    redis.call('SADD', KEYS[1], ARGV[i])
    n = n + 1
    out[#out + 1] = ARGV[i]
  end
end
if n > 0 and redis.call('PTTL', KEYS[1]) < 0 then redis.call('PEXPIRE', KEYS[1], ARGV[2]) end
return out`;

function positiveInt(n: number, what: string): number {
  if (!Number.isSafeInteger(n) || n <= 0)
    throw new RangeError(`${what} must be a positive integer`);
  return n;
}

/**
 * Runs one command with a deadline; any failure (connection, timeout, server error) becomes
 * KvUnavailableError. The deadline also bounds a command queued while the client reconnects.
 */
async function call<T>(op: () => Promise<T>, timeoutMs: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(new KvUnavailableError());
    }, timeoutMs);
  });
  try {
    return await Promise.race([op(), deadline]);
  } catch {
    throw new KvUnavailableError();
  } finally {
    clearTimeout(timer);
  }
}

export class ValkeyKv implements KvStore {
  constructor(
    private readonly client: ValkeyClient,
    private readonly timeoutMs = KV_COMMAND_TIMEOUT_MS,
  ) {}

  get(key: string): Promise<string | null> {
    return call(() => this.client.get(key), this.timeoutMs);
  }

  async setNx(key: string, value: string, ttlSeconds: number): Promise<boolean> {
    const ttl = positiveInt(ttlSeconds, 'ttl');
    return (
      (await call(() => this.client.set(key, value, 'EX', ttl, 'NX'), this.timeoutMs)) === 'OK'
    );
  }

  async set(key: string, value: string, ttlSeconds: number): Promise<void> {
    const ttl = positiveInt(ttlSeconds, 'ttl');
    await call(() => this.client.set(key, value, 'EX', ttl), this.timeoutMs);
  }

  async delete(key: string): Promise<void> {
    await call(() => this.client.del(key), this.timeoutMs);
  }

  async incr(key: string, ttlSeconds: number): Promise<number> {
    const ttl = positiveInt(ttlSeconds, 'ttl');
    return Number(await call(() => this.client.eval(INCR, 1, key, ttl), this.timeoutMs));
  }

  take(key: string): Promise<string | null> {
    return call(() => this.client.getdel(key), this.timeoutMs);
  }

  async hit(key: string, windowMs: number): Promise<{ count: number; ttlMs: number }> {
    const ms = positiveInt(windowMs, 'window');
    const out: unknown = await call(() => this.client.eval(HIT, 1, key, ms), this.timeoutMs);
    const [count, ttlMs]: unknown[] = Array.isArray(out) ? (out as unknown[]) : [];
    if (typeof count !== 'number' || typeof ttlMs !== 'number') throw new KvUnavailableError();
    return { count, ttlMs };
  }

  async touch(key: string, ttlSeconds: number): Promise<boolean> {
    const ttl = positiveInt(ttlSeconds, 'ttl');
    return (await call(() => this.client.pexpire(key, ttl * 1000), this.timeoutMs)) === 1;
  }

  async claimMembers(
    key: string,
    members: readonly string[],
    max: number,
    windowMs: number,
  ): Promise<string[]> {
    const ms = positiveInt(windowMs, 'window');
    const limit = positiveInt(max, 'max');
    if (members.length === 0) return [];
    const out: unknown = await call(
      () => this.client.eval(CLAIM, 1, key, limit, ms, ...members),
      this.timeoutMs,
    );
    if (!Array.isArray(out)) throw new KvUnavailableError();
    return out.map(String);
  }
}

export interface ValkeyKvConfig {
  /** `rediss://host:6379` in production (TLS); `redis://` only for local tests. */
  readonly url: string;
  /** HMAC key for store keys (T-709 AC 5), at least 32 bytes. */
  readonly keySecret: string | Buffer;
  /**
   * Stored key prefix: `ap:` (default) for the API's auth state, `crawl:` (CRAWL_KEY_PREFIX) for the
   * workers' crawl budget (T-714). Each role's cache user may touch only its own prefix.
   */
  readonly keyPrefix?: string;
  readonly username?: string;
  /** Static password, or the current IAM auth token (part 2 wires the token refresh). */
  readonly password?: string;
  /** Per-command timeout; past it the request fails closed. */
  readonly commandTimeoutMs?: number;
}

export function valkeyClientOptions(cfg: ValkeyKvConfig): Omit<RedisOptions, 'replyMapping'> {
  const tls = cfg.url.startsWith('rediss://');
  return {
    // Queue while (re)connecting so a fresh task does not fail its first requests; `call`'s
    // deadline bounds the wait, and a failed connect attempt rejects the queue at once.
    enableOfflineQueue: true,
    maxRetriesPerRequest: 0,
    commandTimeout: cfg.commandTimeoutMs ?? KV_COMMAND_TIMEOUT_MS,
    connectTimeout: 2_000,
    // Keep reconnecting in the background (capped backoff); requests meanwhile fail closed.
    retryStrategy: (attempt) => Math.min(100 * attempt, 1_000),
    ...(cfg.username === undefined ? {} : { username: cfg.username }),
    ...(cfg.password === undefined ? {} : { password: cfg.password }),
    ...(tls ? { tls: { minVersion: 'TLSv1.2' } } : {}),
  };
}

/** Builds the shared store: Valkey client, hashed keys. Call `close()` on shutdown. */
export function createValkeyKv(cfg: ValkeyKvConfig): { kv: KvStore; close: () => Promise<void> } {
  const client = new Redis(cfg.url, valkeyClientOptions(cfg));
  // Errors surface per command as KvUnavailableError; this only stops an unhandled 'error' event.
  client.on('error', () => undefined);
  return {
    kv: hashKeys(new ValkeyKv(client, cfg.commandTimeoutMs), cfg.keySecret, cfg.keyPrefix),
    close: async () => {
      client.disconnect();
      await Promise.resolve();
    },
  };
}

export interface ValkeyIamConfig extends Omit<ValkeyKvConfig, 'password' | 'username'> {
  /** The IAM-enabled ElastiCache user (user id = user name). */
  readonly username: string;
  /** Mints a fresh IAM auth token (`iamTokenProvider`). */
  readonly token: () => Promise<string>;
  /** How often to re-authenticate; tokens live 15 minutes, connections 12 hours. */
  readonly refreshMs?: number;
}

export const IAM_REFRESH_MS = 10 * 60 * 1000;

/** The client surface the refresh touches. */
export interface IamRefreshable {
  readonly options: { password?: string | undefined };
  readonly status: string;
  auth(username: string, password: string): Promise<unknown>;
}

/** One refresh: mint, store for reconnects, re-authenticate the live connection. */
export async function refreshIamAuth(
  client: IamRefreshable,
  cfg: Pick<ValkeyIamConfig, 'username' | 'token'>,
): Promise<void> {
  const token = await cfg.token();
  client.options.password = token;
  if (client.status === 'ready') await client.auth(cfg.username, token);
}

/** Backoff after a failed refresh, so the stored token never ages past its 15 minutes. */
export const IAM_RETRY_MS: readonly number[] = [15_000, 30_000, 60_000];

/**
 * Refreshes every `refreshMs`. A failed refresh is retried after 15 s, 30 s, then every 60 s until
 * one succeeds, then the normal interval resumes. Timers are unref'd: they never hold the process.
 * Returns a stop function.
 */
export function startIamRefresh(
  client: IamRefreshable,
  cfg: Pick<ValkeyIamConfig, 'username' | 'token' | 'refreshMs'>,
): () => void {
  const every = cfg.refreshMs ?? IAM_REFRESH_MS;
  let timer: NodeJS.Timeout | undefined;
  let stopped = false;
  let failures = 0;
  const schedule = (ms: number): void => {
    if (stopped) return;
    timer = setTimeout(tick, ms);
    timer.unref();
  };
  function tick(): void {
    refreshIamAuth(client, cfg).then(
      () => {
        failures = 0;
        schedule(every);
      },
      () => {
        const wait = IAM_RETRY_MS[Math.min(failures, IAM_RETRY_MS.length - 1)] ?? every;
        failures += 1;
        schedule(wait);
      },
    );
  }
  schedule(every);
  return () => {
    stopped = true;
    clearTimeout(timer);
  };
}

/**
 * Mints a fresh token whenever the client starts a reconnect, so a reconnect after a failed
 * periodic refresh does not present an expired token. ioredis waits at least 100 ms
 * (`retryStrategy`) before reconnecting, and minting is a local SigV4 presign with cached
 * credentials. If minting is slower, that attempt fails auth and the next one uses the new token.
 */
export function refreshOnReconnect(
  client: IamRefreshable & { on(event: 'reconnecting', listener: () => void): unknown },
  cfg: Pick<ValkeyIamConfig, 'username' | 'token'>,
): void {
  client.on('reconnecting', () => {
    refreshIamAuth(client, cfg).catch(() => undefined);
  });
}

/**
 * The shared store on ElastiCache with IAM auth (T-709 part 2). Mints the first token before
 * connecting, then every `refreshMs` mints another: the live connection re-authenticates with it
 * (extending its 12-hour limit). A failed refresh is retried with backoff, and every reconnect mints
 * its own token; meanwhile commands keep working on the authenticated connection or fail closed.
 */
export async function createValkeyKvWithIam(
  cfg: ValkeyIamConfig,
): Promise<{ kv: KvStore; close: () => Promise<void> }> {
  if (!cfg.url.startsWith('rediss://')) throw new Error('IAM auth needs a TLS (rediss://) url');
  const first = await cfg.token();
  const client = new Redis(
    cfg.url,
    valkeyClientOptions({ ...cfg, username: cfg.username, password: first }),
  );
  client.on('error', () => undefined);
  refreshOnReconnect(client, cfg);
  const stop = startIamRefresh(client, cfg);
  return {
    kv: hashKeys(new ValkeyKv(client, cfg.commandTimeoutMs), cfg.keySecret, cfg.keyPrefix),
    close: async () => {
      stop();
      client.disconnect();
      await Promise.resolve();
    },
  };
}
