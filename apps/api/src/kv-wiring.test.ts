/** T-810: the API's shared KV store, per environment, and its fail-closed connect. */
import { KvUnavailableError, MemoryKv } from '@autopilot/kv';
import { describe, expect, it, vi } from 'vitest';
import type { Ctx } from './compose-context';
import type { BootConfig } from './config';
import { connectApiKv, type KvConnectors } from './kv-wiring';

const SECRET = 'kv-'.padEnd(40, 'k');
const IAM_URL = 'rediss://autopilot-staging-kv-abc123.serverless.use1.cache.amazonaws.com:6379';

const ctxFor = (cfg: Partial<BootConfig>): Ctx =>
  ({ cfg: { ENV: 'test', KV_KEY_SECRET: SECRET, ...cfg }, fallbacks: [] }) as unknown as Ctx;

function connectors(iam?: () => Promise<{ kv: MemoryKv; close: () => Promise<void> }>) {
  const memory = new MemoryKv();
  const c = {
    local: vi.fn(() => ({ kv: memory, close: () => Promise.resolve() })),
    iam: vi.fn(iam ?? (() => Promise.resolve({ kv: memory, close: () => Promise.resolve() }))),
  };
  return { c: c as unknown as KvConnectors & typeof c, memory };
}

describe('connectApiKv (T-810)', () => {
  it('dev and test without a url: a per-process store, named as a fallback', async () => {
    const ctx = ctxFor({ KV_URL: undefined });
    const { c } = connectors();
    const wired = connectApiKv(ctx, c);
    await wired.ready;
    expect(wired.kv).toBeInstanceOf(MemoryKv);
    expect(ctx.fallbacks).toEqual(['memory-kv']);
    expect(c.local).not.toHaveBeenCalled();
    expect(c.iam).not.toHaveBeenCalled();
  });

  it('dev and test with a plain url: the local Valkey, named as a fallback', async () => {
    const ctx = ctxFor({ KV_URL: 'redis://127.0.0.1:6390/9' });
    const { c } = connectors();
    await connectApiKv(ctx, c).ready;
    expect(c.local).toHaveBeenCalledWith({ url: 'redis://127.0.0.1:6390/9', keySecret: SECRET });
    expect(ctx.fallbacks).toEqual(['local-kv']);
  });

  it.each(['staging', 'prod'] as const)(
    'refuses a memory or plain store in %s even if config let one through',
    (env) => {
      const { c } = connectors();
      expect(() => connectApiKv(ctxFor({ ENV: env, KV_URL: undefined }), c)).toThrow(
        /per-process KV store is for dev and test only/,
      );
      expect(() => connectApiKv(ctxFor({ ENV: env, KV_URL: 'redis://kv:6379' }), c)).toThrow(
        /local KV store without IAM is for dev and test only/,
      );
    },
  );

  it('a rediss:// url connects with IAM as the API cache user, with no fallback', async () => {
    const ctx = ctxFor({
      ENV: 'staging',
      KV_URL: IAM_URL,
      KV_USER: 'autopilot-staging-api',
      KV_CACHE_NAME: 'autopilot-staging-kv',
      AWS_REGION: 'us-east-1',
    });
    const { c, memory } = connectors();
    const wired = connectApiKv(ctx, c);
    await wired.ready;
    expect(c.iam).toHaveBeenCalledTimes(1);
    const calls = c.iam.mock.calls as unknown as Record<string, unknown>[][];
    const arg = calls[0]?.[0] ?? {};
    expect(arg).toMatchObject({
      url: IAM_URL,
      keySecret: SECRET,
      username: 'autopilot-staging-api',
    });
    expect(arg['token']).toBeTypeOf('function');
    expect(ctx.fallbacks).toEqual([]);
    await wired.kv.set('a', '1', 60);
    expect(await memory.get('a')).toBe('1');
  });

  it('commands wait for the connection instead of failing during it', async () => {
    let up: (v: { kv: MemoryKv; close: () => Promise<void> }) => void = () => undefined;
    const memory = new MemoryKv();
    const { c } = connectors(() => new Promise((r) => (up = r)));
    const wired = connectApiKv(
      ctxFor({ ENV: 'staging', KV_URL: IAM_URL, KV_USER: 'u', KV_CACHE_NAME: 'c' }),
      c,
    );
    const pending = wired.kv.incr('n', 60);
    up({ kv: memory, close: () => Promise.resolve() });
    expect(await pending).toBe(1);
  });

  it('a failed connect fails the boot and every command closed, with a value-free message', async () => {
    const { c } = connectors(() => Promise.reject(new Error('token for user secret-ish')));
    const wired = connectApiKv(
      ctxFor({ ENV: 'staging', KV_URL: IAM_URL, KV_USER: 'u', KV_CACHE_NAME: 'c' }),
      c,
    );
    await expect(wired.ready).rejects.toThrow('the shared KV store could not be reached');
    for (const op of [
      () => wired.kv.get('k'),
      () => wired.kv.setNx('k', 'v', 60),
      () => wired.kv.hit('k', 1_000),
      () => wired.kv.take('k'),
    ])
      await expect(op()).rejects.toBeInstanceOf(KvUnavailableError);
    await wired.close();
  });
});
