/** T-717 public unsubscribe: no cookies, never acts on a GET, strict one-click, no token in output. */
import { renderToStaticMarkup } from 'react-dom/server';
import { NextRequest } from 'next/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { clientIpOf, kindFromQuery, sendUnsubscribe } from './notify-api.js';

vi.mock('next/headers', () => ({
  headers: () => Promise.resolve(new Headers({ 'x-forwarded-for': '198.51.100.1, 203.0.113.9' })),
}));
vi.mock('next/navigation', () => ({
  redirect: (to: string) => {
    throw new Error(`redirect:${to}`);
  },
}));

const ORIGIN = 'http://api.internal';
const TOKEN = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQ';
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

function recorder(handler: () => Response) {
  const calls: { url: string; init: RequestInit }[] = [];
  const f = ((url: string, init: RequestInit) => {
    calls.push({ url, init });
    return Promise.resolve(handler());
  }) as unknown as typeof fetch;
  return { f, calls };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe('unsubscribe api call', () => {
  it('posts the token and kind with no cookies', async () => {
    const { f, calls } = recorder(() => json({ ok: true }));
    expect(await sendUnsubscribe(ORIGIN, TOKEN, 'digest', f)).toBe('ok');
    expect(calls[0]?.url).toBe(`${ORIGIN}/v1/notify/unsubscribe`);
    expect(JSON.parse(calls[0]?.init.body as string)).toEqual({ token: TOKEN, kind: 'digest' });
    const headers = calls[0]?.init.headers as Record<string, string>;
    expect(Object.keys(headers).map((k) => k.toLowerCase())).not.toContain('cookie');
  });

  it('forwards the client IP so the API limits each address on its own (T-717 review)', async () => {
    const { f, calls } = recorder(() => json({ ok: true }));
    await sendUnsubscribe(ORIGIN, TOKEN, 'all', f, '203.0.113.9');
    await sendUnsubscribe(ORIGIN, TOKEN, 'all', f);
    const headers = (i: number) => calls[i]?.init.headers as Record<string, string>;
    expect(headers(0)['x-forwarded-for']).toBe('203.0.113.9');
    expect(Object.keys(headers(1)).map((k) => k.toLowerCase())).not.toContain('x-forwarded-for');
  });

  it('the client IP is the hop the load balancer appended, never a left entry the client typed', () => {
    const h = (v?: string) => new Headers(v === undefined ? {} : { 'x-forwarded-for': v });
    expect(clientIpOf(h('198.51.100.1, 203.0.113.9'))).toBe('203.0.113.9');
    expect(clientIpOf(h('203.0.113.9'))).toBe('203.0.113.9');
    expect(clientIpOf(h('2001:db8::1'))).toBe('2001:db8::1');
    for (const bad of [undefined, '', 'not-an-ip', '1.1.1.1, <script>', '999.1.1.1'])
      expect(clientIpOf(h(bad))).toBeNull();
  });

  it('refuses a malformed token without calling the API, and reports unavailable', async () => {
    const { f, calls } = recorder(() => json({ ok: true }));
    expect(await sendUnsubscribe(ORIGIN, 'short', 'all', f)).toBe('invalid');
    expect(calls).toHaveLength(0);
    expect(await sendUnsubscribe(undefined, TOKEN, 'all', f)).toBe('unavailable');
    const failing = recorder(() => json({ error: { code: 'internal' } }, 500));
    expect(await sendUnsubscribe(ORIGIN, TOKEN, 'all', failing.f)).toBe('unavailable');
  });

  it('treats an unknown kind as all', () => {
    expect(kindFromQuery('digest')).toBe('digest');
    expect(kindFromQuery('export_ready')).toBe('all');
    expect(kindFromQuery(null)).toBe('all');
  });
});

describe('/u/:token', () => {
  it('the confirm page never calls the API on render and does not show the token as text', async () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);
    const { default: Page } = await import('../app/u/[token]/page.js');
    const html = renderToStaticMarkup(
      await Page({
        params: Promise.resolve({ token: TOKEN }),
        searchParams: Promise.resolve({ k: 'digest' }),
      }),
    );
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(html).toContain('daily digest emails');
    expect(html).toContain('type="submit"');
    // The token rides only in the hidden form field, never in visible text.
    expect(html.replaceAll(`value="${TOKEN}"`, '')).not.toContain(TOKEN);
  });

  it('shows the invalid state for a bad token and the done state after a result', async () => {
    const { default: Page } = await import('../app/u/[token]/page.js');
    const bad = renderToStaticMarkup(
      await Page({ params: Promise.resolve({ token: 'nope' }), searchParams: Promise.resolve({}) }),
    );
    expect(bad).toContain('not valid');
    expect(bad).not.toContain('type="submit"');
    const done = renderToStaticMarkup(
      await Page({
        params: Promise.resolve({ token: TOKEN }),
        searchParams: Promise.resolve({ result: 'ok' }),
      }),
    );
    expect(done).toContain('Done.');
    expect(done).not.toContain('type="submit"');
  });

  it('the action posts through the API and redirects without the cookie jar', async () => {
    vi.stubEnv('API_INTERNAL_ORIGIN', ORIGIN);
    const { f, calls } = recorder(() => json({ ok: true }));
    vi.stubGlobal('fetch', f);
    const { unsubscribeAction } = await import('../app/u/[token]/actions.js');
    const form = new FormData();
    form.set('token', TOKEN);
    form.set('k', 'needs_you');
    await expect(unsubscribeAction(form)).rejects.toThrow(
      `redirect:/u/${TOKEN}?k=needs_you&result=ok`,
    );
    expect(calls).toHaveLength(1);
    expect((calls[0]?.init.headers as Record<string, string>)['x-forwarded-for']).toBe(
      '203.0.113.9',
    );
    const bad = new FormData();
    bad.set('token', 'x');
    await expect(unsubscribeAction(bad)).rejects.toThrow('redirect:/u/invalid');
    expect(calls).toHaveLength(1);
  });

  it('one-click: POST needs the RFC 8058 body, GET only redirects to the confirm page', async () => {
    vi.stubEnv('API_INTERNAL_ORIGIN', ORIGIN);
    const { f, calls } = recorder(() => json({ ok: true }));
    vi.stubGlobal('fetch', f);
    const { POST, GET } = await import('../app/u/[token]/one-click/route.js');
    const ctx = { params: Promise.resolve({ token: TOKEN }) };
    const url = `https://app.test/u/${TOKEN}/one-click?k=interview`;
    const noBody = await POST(new NextRequest(url, { method: 'POST', body: 'x=1' }), ctx);
    expect(noBody.status).toBe(400);
    expect(calls).toHaveLength(0);
    const ok = await POST(
      new NextRequest(url, { method: 'POST', body: 'List-Unsubscribe=One-Click' }),
      ctx,
    );
    expect(ok.status).toBe(200);
    expect(JSON.parse(calls[0]?.init.body as string)).toEqual({ token: TOKEN, kind: 'interview' });
    const get = await GET(new NextRequest(url), ctx);
    expect(get.status).toBe(303);
    expect(get.headers.get('location')).toBe(`https://app.test/u/${TOKEN}?k=interview`);
    expect(calls).toHaveLength(1);
  });
});
