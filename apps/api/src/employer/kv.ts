/**
 * The employer API's shared KV store (T-965 part 5, T-709). It holds only the employer rate limits,
 * under the `emp:` prefix, as its own cache user (`autopilot-<env>-employer`), whose access string
 * allows `emp:*` and nothing else, so the employer process can never read or spend the candidate
 * API's `ap:*` auth state.
 *
 * Deployed: ElastiCache for Valkey with IAM auth over TLS. Dev and test: a local Valkey, or a
 * per-process memory store (config refuses both outside them). As in the candidate API's
 * kv-wiring.ts (not imported: the employer surfaces stay apart, D11), the store is handed out at
 * once and every command waits for the connection; `ready` settles when it is up.
 */
import {
  createValkeyKv,
  createValkeyKvWithIam,
  EMPLOYER_KEY_PREFIX,
  iamTokenProvider,
  KvUnavailableError,
  MemoryKv,
  type KvStore,
} from '@autopilot/kv';
import type { EmployerBootConfig } from './config.js';

type Connected = { kv: KvStore; close: () => Promise<void> };

export interface EmployerKvConnectors {
  readonly local: (cfg: Parameters<typeof createValkeyKv>[0]) => Connected;
  readonly iam: (cfg: Parameters<typeof createValkeyKvWithIam>[0]) => Promise<Connected>;
}

export interface WiredEmployerKv {
  readonly kv: KvStore;
  /** Settles once the store is connected; rejects when it could not be (boot fails). */
  readonly ready: Promise<void>;
  close(): Promise<void>;
}

const REAL: EmployerKvConnectors = { local: createValkeyKv, iam: createValkeyKvWithIam };

export class EmployerKvError extends Error {
  constructor() {
    super('the shared KV store could not be reached');
    this.name = 'EmployerKvError';
  }
}

export function connectEmployerKv(
  cfg: EmployerBootConfig,
  now: () => number,
  connectors: EmployerKvConnectors = REAL,
): WiredEmployerKv {
  const url = cfg.KV_URL;
  const keySecret = cfg.KV_KEY_SECRET ?? '';
  // Config allows these two only in dev and test.
  if (url === undefined)
    return { kv: new MemoryKv(now), ready: Promise.resolve(), close: () => Promise.resolve() };
  if (!url.startsWith('rediss://')) {
    const store = connectors.local({ url, keySecret, keyPrefix: EMPLOYER_KEY_PREFIX });
    return { kv: store.kv, ready: Promise.resolve(), close: store.close };
  }
  const username = cfg.KV_USER ?? '';
  const pending = connectors.iam({
    url,
    keySecret,
    keyPrefix: EMPLOYER_KEY_PREFIX,
    username,
    token: iamTokenProvider({
      cacheName: cfg.KV_CACHE_NAME ?? '',
      userId: username,
      region: cfg.AWS_REGION ?? '',
    }),
  });
  const settled = pending.then(
    (store) => ({ ok: true as const, store }),
    (err: unknown) => ({ ok: false as const, err }),
  );
  const ready = settled.then((r) => {
    if (!r.ok) throw new EmployerKvError();
  });
  ready.catch(() => undefined);
  return {
    kv: deferredKv(settled),
    ready,
    close: async () => {
      const r = await settled;
      if (r.ok) await r.store.close();
    },
  };
}

type Settled = Promise<{ ok: true; store: Connected } | { ok: false; err: unknown }>;

/** A store whose commands wait for the connection and fail closed when it never came up. */
function deferredKv(settled: Settled): KvStore {
  const store = async (): Promise<KvStore> => {
    const r = await settled;
    if (!r.ok) throw new KvUnavailableError();
    return r.store.kv;
  };
  return {
    get: async (key) => (await store()).get(key),
    setNx: async (key, value, ttl) => (await store()).setNx(key, value, ttl),
    set: async (key, value, ttl) => (await store()).set(key, value, ttl),
    delete: async (key) => (await store()).delete(key),
    incr: async (key, ttl) => (await store()).incr(key, ttl),
    take: async (key) => (await store()).take(key),
    hit: async (key, windowMs) => (await store()).hit(key, windowMs),
    touch: async (key, ttl) => (await store()).touch(key, ttl),
    claimMembers: async (key, members, max, windowMs) =>
      (await store()).claimMembers(key, members, max, windowMs),
  };
}
