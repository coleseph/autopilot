/**
 * The API's shared KV store (T-709, ADR-0027; wired by T-810). ElastiCache Serverless for Valkey
 * with IAM auth over TLS in deployed environments; a plain local Valkey, or a per-process memory
 * store, only in dev and test (config refuses anything else outside them).
 *
 * The IAM path mints its first token before it connects, which is async, while composition is not.
 * So the store is handed out at once and every command waits for the connection; `ready` settles
 * when it is up, and main awaits it before listening, so a deploy that cannot reach the cache fails
 * its boot instead of answering 503s. A command after a failed connect fails closed
 * (KvUnavailableError), like any other store failure.
 */
import {
  createValkeyKv,
  createValkeyKvWithIam,
  iamTokenProvider,
  KvUnavailableError,
  MemoryKv,
  type KvStore,
} from '@autopilot/kv';
import { CompositionError, type Ctx } from './compose-context.js';
import { isLocal } from './config.js';

/** compose.ts's rule, here without importing the root (no cycle). */
function localOnly(ctx: Ctx, what: string, tag: string): void {
  if (!isLocal(ctx.cfg.ENV)) throw new CompositionError(`${what} is for dev and test only`);
  ctx.fallbacks.push(tag);
}

export interface WiredKv {
  readonly kv: KvStore;
  /** Settles once the store is connected; rejects when it could not be (boot fails). */
  readonly ready: Promise<void>;
  close(): Promise<void>;
}

type Connected = { kv: KvStore; close: () => Promise<void> };

export interface KvConnectors {
  readonly local: (cfg: { url: string; keySecret: string }) => Connected;
  readonly iam: (cfg: Parameters<typeof createValkeyKvWithIam>[0]) => Promise<Connected>;
}

const REAL: KvConnectors = { local: createValkeyKv, iam: createValkeyKvWithIam };

export function connectApiKv(ctx: Ctx, connectors: KvConnectors = REAL): WiredKv {
  const { cfg } = ctx;
  const url = cfg.KV_URL;
  const keySecret = cfg.KV_KEY_SECRET ?? '';
  if (url === undefined) {
    localOnly(ctx, 'a per-process KV store', 'memory-kv');
    return { kv: new MemoryKv(), ready: Promise.resolve(), close: () => Promise.resolve() };
  }
  if (!url.startsWith('rediss://')) {
    localOnly(ctx, 'a local KV store without IAM', 'local-kv');
    const store = connectors.local({ url, keySecret });
    return { kv: store.kv, ready: Promise.resolve(), close: store.close };
  }
  const user = cfg.KV_USER ?? '';
  const pending = connectors.iam({
    url,
    keySecret,
    username: user,
    token: iamTokenProvider({
      cacheName: cfg.KV_CACHE_NAME ?? '',
      userId: user,
      region: cfg.AWS_REGION ?? '',
    }),
  });
  // Handled here so a failed connect is never an unhandled rejection; `ready` carries it to boot.
  const settled = pending.then(
    (store) => ({ ok: true as const, store }),
    (err: unknown) => ({ ok: false as const, err }),
  );
  const ready = settled.then((r) => {
    if (!r.ok) throw new CompositionError('the shared KV store could not be reached');
  });
  // Awaited by main; a test that never awaits it must not see an unhandled rejection.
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
export function deferredKv(settled: Settled): KvStore {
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
