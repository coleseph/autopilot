/** T-908 criterion 3 (layer L1): the guard lets loopback through and refuses anything else, recorded. */
import { hostOf, installEgressGuard, isLoopbackHost, type EgressTarget } from './egress';

function target(): EgressTarget & { calls: string[] } {
  const calls: string[] = [];
  class Xhr {
    open(_method: string, url: string): void {
      calls.push(`xhr ${url}`);
    }
  }
  class Ws {
    readonly opened = true;
    constructor(url: string) {
      calls.push(`ws ${url}`);
    }
  }
  return {
    calls,
    fetch: (input: unknown) => {
      calls.push(`fetch ${String(input)}`);
      return Promise.resolve({ ok: true });
    },
    XMLHttpRequest: Xhr,
    WebSocket: Ws,
  };
}

describe('egress guard (T-908 criterion 3)', () => {
  it('knows loopback hosts', () => {
    for (const h of ['127.0.0.1', '127.9.9.9', 'localhost', '::1', '[::1]'])
      expect(isLoopbackHost(h)).toBe(true);
    for (const h of ['example.invalid', '10.0.2.2', '128.0.0.1', '127.0.0.1.evil.test'])
      expect(isLoopbackHost(h)).toBe(false);
  });

  it('reads the host of a string, a URL and a request-like object; a relative path has none', () => {
    expect(hostOf('http://127.0.0.1:3000/x')).toBe('127.0.0.1');
    expect(hostOf(new URL('https://example.invalid/a'))).toBe('example.invalid');
    expect(hostOf({ url: 'https://example.invalid/a' })).toBe('example.invalid');
    expect(hostOf('/v1/insights')).toBeNull();
  });

  it('passes loopback through and refuses a planted call to an outside host', async () => {
    const t = target();
    const guard = installEgressGuard(t);
    const fetchFn = t.fetch as (u: string) => Promise<unknown>;
    await expect(fetchFn('http://127.0.0.1:4000/v1/insights')).resolves.toEqual({ ok: true });
    await expect(fetchFn('https://example.invalid/')).rejects.toThrow('refused example.invalid');
    expect(t.calls).toEqual(['fetch http://127.0.0.1:4000/v1/insights']);
    expect(guard.take()).toEqual(['example.invalid']);
    expect(guard.take()).toEqual([]);
  });

  it('refuses XMLHttpRequest and WebSocket the same way', () => {
    const t = target();
    const guard = installEgressGuard(t);
    const Xhr = t.XMLHttpRequest as new () => { open(m: string, u: string): void };
    const Ws = t.WebSocket as new (u: string) => object;
    new Xhr().open('GET', 'http://localhost:1/ok');
    new Ws('ws://127.0.0.1:1/ok');
    expect(() => {
      new Xhr().open('GET', 'https://example.invalid/x');
    }).toThrow('refused');
    expect(() => new Ws('wss://example.invalid/socket')).toThrow('refused');
    expect(t.calls).toEqual(['xhr http://localhost:1/ok', 'ws ws://127.0.0.1:1/ok']);
    expect(guard.take()).toEqual(['example.invalid', 'example.invalid']);
  });

  it('restores the originals', () => {
    const t = target();
    const before = t.fetch;
    const guard = installEgressGuard(t);
    expect(t.fetch).not.toBe(before);
    guard.restore();
    expect(t.fetch).toBe(before);
  });
});
