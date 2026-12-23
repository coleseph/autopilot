import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { assertOrigin, smoke } from './smoke.ts';

const LOGIN = '<main><a href="/auth/login">Continue</a></main>';
let server: Server | undefined;

async function serve(
  routes: Record<string, { status?: number; headers?: Record<string, string>; body?: string }>,
): Promise<{ origin: string; hits: string[] }> {
  const hits: string[] = [];
  server = createServer((req, res) => {
    hits.push(`${req.method ?? ''} ${req.url ?? ''} cookie=${req.headers.cookie ?? ''}`);
    const r = routes[req.url ?? ''];
    res.writeHead(r?.status ?? 404, r?.headers ?? {});
    res.end(r?.body ?? '');
  });
  await new Promise<void>((resolve) => server?.listen(0, '127.0.0.1', resolve));
  return { origin: `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`, hits };
}

afterEach(async () => {
  const s = server;
  if (s !== undefined)
    await new Promise<void>((resolve) => {
      s.close(() => {
        resolve();
      });
    });
  server = undefined;
});

const good = {
  '/readyz': { status: 200, body: '{"ok":true}' },
  '/login': {
    status: 200,
    headers: { 'content-security-policy': "default-src 'self'" },
    body: LOGIN,
  },
};

describe('smoke', () => {
  it('passes on a healthy deployment, with three read-only GETs and no cookie', async () => {
    const { origin, hits } = await serve(good);
    const r = await smoke({
      apiOrigin: origin,
      appOrigin: origin,
      timeoutMs: 1000,
      intervalMs: 10,
    });
    expect(r.ok).toBe(true);
    expect(hits).toEqual(['GET /readyz cookie=', 'GET /login cookie=', 'GET /readyz cookie=']);
  });

  it('fails when the login page has no CSP header', async () => {
    const { origin } = await serve({ ...good, '/login': { status: 200, body: LOGIN } });
    const r = await smoke({ apiOrigin: origin, appOrigin: origin, timeoutMs: 50, intervalMs: 10 });
    expect(r.ok).toBe(false);
    expect(r.checks.find((c) => c.name === 'app /login')?.detail).toMatch(
      /content-security-policy/,
    );
  });

  it('fails when the sign-in link is missing', async () => {
    const { origin } = await serve({
      ...good,
      '/login': { status: 200, headers: { 'content-security-policy': 'x' }, body: '<p>hi</p>' },
    });
    const r = await smoke({ apiOrigin: origin, appOrigin: origin, timeoutMs: 50, intervalMs: 10 });
    expect(r.checks.find((c) => c.name === 'app /login')?.detail).toMatch(/sign-in link/);
  });

  it('does not follow a redirect (a login wall is a failure, not something to chase)', async () => {
    const { origin, hits } = await serve({
      ...good,
      '/login': { status: 302, headers: { location: '/elsewhere' } },
    });
    const r = await smoke({ apiOrigin: origin, appOrigin: origin, timeoutMs: 50, intervalMs: 10 });
    expect(r.ok).toBe(false);
    expect(hits.some((h) => h.includes('/elsewhere'))).toBe(false);
  });

  it('retries until the deadline, then fails', async () => {
    const { origin } = await serve({});
    let t = 0;
    const slept: number[] = [];
    const r = await smoke({
      apiOrigin: origin,
      appOrigin: origin,
      timeoutMs: 120_000,
      intervalMs: 5_000,
      now: () => t,
      sleep: (ms) => {
        slept.push(ms);
        t += ms;
        return Promise.resolve();
      },
    });
    expect(r.ok).toBe(false);
    expect(t).toBeGreaterThanOrEqual(115_000);
    expect(r.attempts).toBeGreaterThan(20);
  });

  it('passes once a slow deployment comes up', async () => {
    let ready = false;
    const base = await serve(good);
    const calls: string[] = [];
    const flaky: typeof fetch = (input, init) => {
      calls.push(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
      if (!ready && calls.length >= 3) ready = true;
      return ready ? fetch(input, init) : Promise.reject(new Error('connection refused'));
    };
    const r = await smoke({
      apiOrigin: base.origin,
      appOrigin: base.origin,
      fetchFn: flaky,
      intervalMs: 1,
      sleep: () => Promise.resolve(),
    });
    expect(r.ok).toBe(true);
    expect(r.attempts).toBeGreaterThan(1);
  });

  it('refuses a plain-http or odd origin', () => {
    expect(() => assertOrigin('http://api.example.com')).toThrow(/https/);
    expect(() => assertOrigin('https://api.example.com/path?x')).toThrow(/https/);
    expect(assertOrigin('https://api.example.com/')).toBe('https://api.example.com');
  });
});
