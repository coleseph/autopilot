import { Readable } from 'node:stream';
import type { Resolver, Transport, TransportRequest } from '@autopilot/sources';
import { describe, expect, it } from 'vitest';
import { createTermsFetcher, TERMS_PAGE_MAX_BYTES } from './fetcher.js';

const UA = 'AutopilotBot/1.0 (+https://autopilot.example/bot)';
const resolve: Resolver = () => Promise.resolve([{ address: '93.184.216.34', family: 4 }]);

interface Reply {
  status: number;
  headers?: Record<string, string>;
  body?: Buffer;
}
function transport(answer: (u: URL) => Reply): Transport & { seen: string[] } {
  const seen: string[] = [];
  const t = ((req: TransportRequest) => {
    seen.push(req.url.href);
    const r = answer(req.url);
    return Promise.resolve({
      status: r.status,
      headers: r.headers ?? {},
      body: Readable.from(r.body === undefined ? [] : [r.body]),
    });
  }) as Transport & { seen: string[] };
  t.seen = seen;
  return t;
}
const make = (t: Transport, hosts = ['ok.example', 'also.example']) =>
  createTermsFetcher({ userAgent: UA, hosts, transport: t, resolve });

describe('terms watcher fetcher (T-953, watchdog condition 4)', () => {
  it('reads a listed page', async () => {
    const t = transport(() => ({
      status: 200,
      headers: { 'content-type': 'text/html' },
      body: Buffer.from('<p>x</p>'),
    }));
    const res = await make(t)({ url: 'https://ok.example/terms' });
    expect(res.status).toBe(200);
    expect(res.body.toString()).toBe('<p>x</p>');
  });

  it('refuses a host that is not on the list before any request', async () => {
    const t = transport(() => ({ status: 200 }));
    await expect(make(t)({ url: 'https://evil.example/terms' })).rejects.toThrow(/not allowed/u);
    expect(t.seen).toEqual([]);
  });

  it('follows a redirect to another listed host', async () => {
    const t = transport((u) =>
      u.hostname === 'ok.example'
        ? { status: 301, headers: { location: 'https://also.example/terms' } }
        : { status: 200, headers: { 'content-type': 'text/html' }, body: Buffer.from('hi') },
    );
    const res = await make(t)({ url: 'https://ok.example/terms' });
    expect(res.url).toBe('https://also.example/terms');
  });

  it('refuses a redirect hop that leaves the list', async () => {
    const t = transport(() => ({ status: 302, headers: { location: 'https://evil.example/x' } }));
    await expect(make(t)({ url: 'https://ok.example/terms' })).rejects.toThrow(/not allowed/u);
    expect(t.seen).toEqual(['https://ok.example/terms']);
  });

  it('stops after three redirects', async () => {
    const t = transport((u) => ({
      status: 302,
      headers: { location: `https://ok.example/${u.pathname}x` },
    }));
    await expect(make(t)({ url: 'https://ok.example/a' })).rejects.toThrow(/redirects/u);
  });

  it('caps the bytes it reads', async () => {
    const t = transport(() => ({ status: 200, body: Buffer.alloc(TERMS_PAGE_MAX_BYTES + 1, 97) }));
    await expect(make(t)({ url: 'https://ok.example/terms' })).rejects.toThrow(/exceeds/u);
  });

  it('never uses plain http', async () => {
    const t = transport(() => ({ status: 200 }));
    await expect(make(t)({ url: 'http://ok.example/terms' })).rejects.toThrow();
    expect(t.seen).toEqual([]);
  });
});
