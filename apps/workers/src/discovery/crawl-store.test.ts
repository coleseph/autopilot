/** T-703 part 2b: the deferred crawl store forwards once connected and fails closed otherwise. */
import { MemoryKv } from '@autopilot/kv';
import { describe, expect, it, vi } from 'vitest';
import { deferredCrawlStore } from './crawl-store.js';

describe('deferredCrawlStore', () => {
  it('forwards hit, get and set to the connected store, and closes it', async () => {
    const kv = new MemoryKv();
    const close = vi.fn(() => Promise.resolve());
    const crawl = deferredCrawlStore(Promise.resolve({ kv, close }));
    expect((await crawl.store.hit('h', 1000)).count).toBe(1);
    expect((await crawl.store.hit('h', 1000)).count).toBe(2);
    await crawl.store.set('k', 'v', 60);
    expect(await crawl.store.get('k')).toBe('v');
    await crawl.close();
    expect(close).toHaveBeenCalledOnce();
  });

  it('a failed connect makes every call throw (the limiter fails closed), and close still resolves', async () => {
    const crawl = deferredCrawlStore(Promise.reject(new Error('no token')));
    await expect(crawl.store.hit('h', 1000)).rejects.toThrow('no token');
    await expect(crawl.store.get('k')).rejects.toThrow('no token');
    await expect(crawl.store.set('k', 'v', 1)).rejects.toThrow('no token');
    await expect(crawl.close()).resolves.toBeUndefined();
  });
});
