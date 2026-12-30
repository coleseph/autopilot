import { readFileSync } from 'node:fs';
import { employerInvitationsCreate, employerMe } from '@autopilot/contracts/employer';
import { describe, expect, it, vi } from 'vitest';
import { call, employerApiOrigin, forwardedCookies, pathOf } from './api.js';
import { allowedTarget, completeSignIn, signOut, startSignIn } from './auth-flow.js';
import { buildCsp, HSTS_VALUE, securityHeaders } from './csp.js';

const ORIGIN = 'http://employer-api.internal:3001';
const json = (body: unknown, init: ResponseInit = {}) =>
  new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'content-type': 'application/json' },
    ...init,
  });

describe('employer CSP and headers (T-965 part 3)', () => {
  const prod = buildCsp({ nonce: 'n0', dev: false });

  it('lets the browser talk only to this origin, with nonce scripts and no unsafe sources', () => {
    expect(prod).toContain("connect-src 'self';");
    expect(prod).toContain("script-src 'self' 'nonce-n0' 'strict-dynamic';");
    expect(prod).toContain("frame-ancestors 'none'");
    expect(prod).toContain("form-action 'self'");
    expect(prod).not.toMatch(/unsafe-(inline|eval)/);
    expect(prod).not.toContain('http');
  });

  it('sends no referrer and denies every device permission', () => {
    const h = securityHeaders();
    expect(h['referrer-policy']).toBe('no-referrer');
    expect(h['permissions-policy']).toContain('microphone=()');
    expect(h['x-frame-options']).toBe('DENY');
  });

  it('keeps next.config.ts HSTS equal to the constant', () => {
    const config = readFileSync(new URL('../../next.config.ts', import.meta.url), 'utf8');
    expect(config).toContain(`const HSTS_VALUE = '${HSTS_VALUE}';`);
  });
});

describe('calls to the employer API', () => {
  it('forwards only the employer cookies, never a candidate one', () => {
    expect(
      forwardedCookies(
        '__Host-ap_session=cand; __Host-ape_session=emp; other=1; __Host-ape_csrf=c',
      ),
    ).toBe('__Host-ape_session=emp; __Host-ape_csrf=c');
  });

  it('accepts only a bare http(s) origin', () => {
    expect(employerApiOrigin({ EMPLOYER_API_INTERNAL_ORIGIN: ORIGIN })).toBe(ORIGIN);
    expect(employerApiOrigin({ EMPLOYER_API_INTERNAL_ORIGIN: `${ORIGIN}/v1` })).toBeUndefined();
    expect(employerApiOrigin({ EMPLOYER_API_INTERNAL_ORIGIN: 'http://u:p@x' })).toBeUndefined();
    expect(employerApiOrigin({})).toBeUndefined();
  });

  it('encodes path parameters so they cannot add a segment', () => {
    expect(pathOf('/v1/employer/orgs/:orgId/members', { orgId: '../x' })).toBe(
      '/v1/employer/orgs/..%2Fx/members',
    );
    expect(() => pathOf('/v1/employer/orgs/:orgId', {})).toThrow();
  });

  it('echoes the CSRF cookie on a write and not on a read', async () => {
    const f = vi.fn<(url: URL, init?: RequestInit) => Promise<Response>>(() =>
      Promise.resolve(
        json({
          id: '00000000-0000-4000-8000-000000000001',
          token: 'a'.repeat(43),
          expiresAt: '2027-01-01T00:00:00.000Z',
        }),
      ),
    );
    const cookieHeader = '__Host-ape_session=s; __Host-ape_csrf=tok%2B1';
    await call(
      employerInvitationsCreate,
      {
        params: { orgId: '00000000-0000-4000-8000-000000000002' },
        body: { email: 'a@b.co', role: 'viewer' },
      },
      { origin: ORIGIN, cookieHeader, fetch: f as unknown as typeof fetch },
    );
    const write = f.mock.calls[0]?.[1]?.headers as Record<string, string>;
    expect(write['x-csrf-token']).toBe('tok+1');
    f.mockImplementationOnce(() =>
      Promise.resolve(
        json({ id: '00000000-0000-4000-8000-000000000001', email: 'a@b.co', displayName: null }),
      ),
    );
    await call(
      employerMe,
      {},
      { origin: ORIGIN, cookieHeader, fetch: f as unknown as typeof fetch },
    );
    const read = f.mock.calls[1]?.[1]?.headers as Record<string, string>;
    expect(read['x-csrf-token']).toBeUndefined();
  });

  it('turns a refusal, a bad body or a network error into a status with no API text', async () => {
    const refused = vi.fn(() =>
      Promise.resolve(
        json({ error: { code: 'rate_limited', message: 'secret detail' } }, { status: 429 }),
      ),
    );
    expect(
      await call(employerMe, {}, { origin: ORIGIN, cookieHeader: '', fetch: refused }),
    ).toEqual({ ok: false, status: 429, code: 'rate_limited' });
    const bad = vi.fn(() => Promise.resolve(json({ nope: true })));
    expect(await call(employerMe, {}, { origin: ORIGIN, cookieHeader: '', fetch: bad })).toEqual({
      ok: false,
      status: 502,
    });
    const down = vi.fn(() => Promise.reject(new Error('ECONNREFUSED')));
    expect(await call(employerMe, {}, { origin: ORIGIN, cookieHeader: '', fetch: down })).toEqual({
      ok: false,
      status: 503,
    });
    expect(await call(employerMe, {}, { origin: undefined, cookieHeader: '' })).toEqual({
      ok: false,
      status: 503,
    });
  });
});

describe('employer sign-in flow', () => {
  const self = new URL('https://employers.example.com/auth/login');

  it('sends the browser only to the provider authorize page', () => {
    expect(
      allowedTarget(new URL('https://api.workos.com/user_management/authorize?x=1'), self),
    ).toBe(true);
    expect(allowedTarget(new URL('https://api.workos.com/other'), self)).toBe(false);
    expect(allowedTarget(new URL('https://evil.example/user_management/authorize'), self)).toBe(
      false,
    );
    expect(
      allowedTarget(new URL('https://u:p@api.workos.com/user_management/authorize'), self),
    ).toBe(false);
    expect(allowedTarget(new URL('https://employers.example.com/auth/callback'), self)).toBe(false);
  });

  it('keeps the state cookie and refuses an off-list target', async () => {
    const ok = vi.fn(() =>
      Promise.resolve(
        json(
          { authorizationUrl: 'https://api.workos.com/user_management/authorize?state=s' },
          {
            headers: {
              'content-type': 'application/json',
              'set-cookie': '__Host-ape_state=s; Path=/; Secure; HttpOnly',
            },
          },
        ),
      ),
    );
    const res = await startSignIn(new Request(self), {
      apiOrigin: ORIGIN,
      fetch: ok,
    });
    expect(res.status).toBe(303);
    expect(res.headers.get('location')).toContain('api.workos.com');
    expect(res.headers.getSetCookie()).toEqual(['__Host-ape_state=s; Path=/; Secure; HttpOnly']);
    const evil = vi.fn(() => Promise.resolve(json({ authorizationUrl: 'https://evil.example/' })));
    const refused = await startSignIn(new Request(self), {
      apiOrigin: ORIGIN,
      fetch: evil,
    });
    expect(refused.headers.get('location')).toBe(
      'https://employers.example.com/sign-in?reason=unavailable',
    );
  });

  it('refuses a callback without a valid code and state before calling the API', async () => {
    const f = vi.fn();
    const res = await completeSignIn(
      new Request('https://employers.example.com/auth/callback?code=x'),
      {
        apiOrigin: ORIGIN,
        fetch: f,
      },
    );
    expect(res.headers.get('location')).toBe('https://employers.example.com/sign-in?reason=failed');
    expect(f).not.toHaveBeenCalled();
  });

  it('completes sign-in and passes on only the employer cookies', async () => {
    const headers = new Headers({ 'content-type': 'application/json' });
    headers.append('set-cookie', '__Host-ape_session=s; Path=/; Secure; HttpOnly');
    headers.append('set-cookie', 'ap_session=leak; Path=/');
    const f = vi.fn(() =>
      Promise.resolve(new Response(JSON.stringify({ status: 'signed_in' }), { headers })),
    );
    const res = await completeSignIn(
      new Request('https://employers.example.com/auth/callback?code=c&state=s', {
        headers: { cookie: '__Host-ape_state=t; ap_session=x' },
      }),
      { apiOrigin: ORIGIN, fetch: f },
    );
    expect(res.headers.get('location')).toBe('https://employers.example.com/');
    expect(res.headers.getSetCookie()).toEqual(['__Host-ape_session=s; Path=/; Secure; HttpOnly']);
    const [url, init] = f.mock.calls[0] as unknown as [URL, RequestInit];
    expect(url.searchParams.get('code')).toBe('c');
    expect((init.headers as Record<string, string>).cookie).toBe('__Host-ape_state=t');
  });

  it('turns a refused or failed callback into a plain reason', async () => {
    const req = () => new Request('https://employers.example.com/auth/callback?code=c&state=s');
    const refused = await completeSignIn(req(), {
      apiOrigin: ORIGIN,
      fetch: () => Promise.resolve(new Response('{}', { status: 401 })),
    });
    expect(refused.headers.get('location')).toBe(
      'https://employers.example.com/sign-in?reason=failed',
    );
    const down = await completeSignIn(req(), {
      apiOrigin: ORIGIN,
      fetch: () => Promise.reject(new Error('down')),
    });
    expect(down.headers.get('location')).toBe(
      'https://employers.example.com/sign-in?reason=unavailable',
    );
  });

  it('signs out only from this origin', async () => {
    const f = vi.fn(() =>
      Promise.resolve(
        json({ ok: true }, { headers: { 'set-cookie': '__Host-ape_session=; Max-Age=0' } }),
      ),
    );
    const cross = new Request('https://employers.example.com/auth/logout', {
      method: 'POST',
      headers: {
        origin: 'https://evil.example',
        host: 'employers.example.com',
        cookie: '__Host-ape_csrf=c',
      },
    });
    expect((await signOut(cross, { apiOrigin: ORIGIN, fetch: f })).status).toBe(403);
    expect(f).not.toHaveBeenCalled();
    const same = new Request('https://employers.example.com/auth/logout', {
      method: 'POST',
      headers: {
        origin: 'https://employers.example.com',
        host: 'employers.example.com',
        cookie: '__Host-ape_csrf=c',
      },
    });
    const out = await signOut(same, { apiOrigin: ORIGIN, fetch: f });
    expect(out.status).toBe(303);
    expect(out.headers.getSetCookie()).toEqual(['__Host-ape_session=; Max-Age=0']);
  });
});
