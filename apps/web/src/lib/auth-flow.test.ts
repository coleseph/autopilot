import { describe, expect, it } from 'vitest';
import { completeSignIn, startSignIn } from './auth-flow.js';

const API = 'http://api.test:3001';
const WORKOS = 'https://api.workos.com/user_management/authorize';
const reqUrl = (path: string, cookie?: string) =>
  new Request(`https://app.test${path}`, cookie ? { headers: { cookie } } : {});

function apiReply(body: unknown, status: number, setCookies: string[] = []): Response {
  const h = new Headers({ 'content-type': 'application/json' });
  for (const c of setCookies) h.append('set-cookie', c);
  return new Response(JSON.stringify(body), { status, headers: h });
}

describe('startSignIn', () => {
  it('sends the browser to WorkOS and keeps the API state cookie', async () => {
    const res = await startSignIn(reqUrl('/auth/login'), {
      apiOrigin: API,
      fetch: () =>
        Promise.resolve(
          apiReply({ authorizationUrl: `${WORKOS}?state=s1` }, 200, [
            '__Host-ap_state=sig; Path=/; Secure; HttpOnly; SameSite=Lax',
          ]),
        ),
    });
    expect(res.status).toBe(303);
    expect(res.headers.get('location')).toBe(`${WORKOS}?state=s1`);
    expect(res.headers.getSetCookie()).toEqual([
      '__Host-ap_state=sig; Path=/; Secure; HttpOnly; SameSite=Lax',
    ]);
  });

  it.each([
    ['an http authorization URL', { authorizationUrl: 'http://evil.test/x' }],
    ['credentials in the URL', { authorizationUrl: 'https://user:pw@evil.test/x' }],
    ['a malformed body', { nope: 1 }],
  ])('refuses %s', async (_n, body) => {
    const res = await startSignIn(reqUrl('/auth/login'), {
      apiOrigin: API,
      fetch: () => Promise.resolve(apiReply(body, 200)),
    });
    expect(res.headers.get('location')).toBe('https://app.test/login?reason=unavailable');
  });

  it.each([
    ['another https host', 'https://evil.test/user_management/authorize?state=s1'],
    ['a lookalike host', 'https://api.workos.com.evil.test/user_management/authorize?state=s1'],
    ['a subdomain of the provider', 'https://x.api.workos.com/user_management/authorize'],
    ['another port on the provider', 'https://api.workos.com:8443/user_management/authorize'],
    ['another path on the provider', 'https://api.workos.com/sso/authorize?state=s1'],
    [
      'a path that only starts like the endpoint',
      'https://api.workos.com/user_management/authorize/x',
    ],
    ['an http provider URL', 'http://api.workos.com/user_management/authorize'],
    ['a relative URL', '/user_management/authorize'],
  ])(
    'T-510: test for ASVS V3.7.2 refuses %s as the sign-in redirect',
    async (_n, authorizationUrl) => {
      const res = await startSignIn(reqUrl('/auth/login'), {
        apiOrigin: API,
        fetch: () => Promise.resolve(apiReply({ authorizationUrl }, 200)),
      });
      expect(res.status).toBe(303);
      expect(res.headers.get('location')).toBe('https://app.test/login?reason=unavailable');
    },
  );

  it('follows the dev sign-in straight back to its own http localhost callback (dev:stack)', async () => {
    const local = new Request('http://localhost:3000/auth/login');
    const target = 'http://localhost:3000/auth/callback?code=dev_1&state=s1';
    const res = await startSignIn(local, {
      apiOrigin: API,
      fetch: () => Promise.resolve(apiReply({ authorizationUrl: target }, 200)),
    });
    expect(res.headers.get('location')).toBe(target);
  });

  it.each([
    ['another http origin', 'http://localhost:4000/auth/callback?code=x'],
    ['another path on the same origin', 'http://localhost:3000/elsewhere?code=x'],
  ])('refuses %s even on localhost', async (_n, authorizationUrl) => {
    const res = await startSignIn(new Request('http://localhost:3000/auth/login'), {
      apiOrigin: API,
      fetch: () => Promise.resolve(apiReply({ authorizationUrl }, 200)),
    });
    expect(res.headers.get('location')).toBe('http://localhost:3000/login?reason=unavailable');
  });

  it('forwards stepUp=true and only the app cookies', async () => {
    const seen: { url: string; cookie: string | null }[] = [];
    await startSignIn(reqUrl('/auth/login?stepUp=true', '__Host-ap_session=a; tracker=1'), {
      apiOrigin: API,
      fetch: (url, init) => {
        seen.push({
          url: typeof url === 'string' ? url : url instanceof URL ? url.href : url.url,
          cookie: new Headers(init?.headers).get('cookie'),
        });
        return Promise.resolve(apiReply({ authorizationUrl: `${WORKOS}?state=s1` }, 200));
      },
    });
    expect(seen).toEqual([
      { url: `${API}/v1/auth/sign-in?stepUp=true`, cookie: '__Host-ap_session=a' },
    ]);
  });

  it('is unavailable without an API origin or when the API is down', async () => {
    expect(
      (await startSignIn(reqUrl('/auth/login'), { apiOrigin: undefined })).headers.get('location'),
    ).toContain('unavailable');
    const down = await startSignIn(reqUrl('/auth/login'), {
      apiOrigin: API,
      fetch: () => Promise.reject(new Error('down')),
    });
    expect(down.headers.get('location')).toContain('unavailable');
  });
});

describe('completeSignIn', () => {
  const cookies = [
    '__Host-ap_session=s; Path=/; Secure; HttpOnly',
    '__Host-ap_csrf=c; Path=/; Secure',
  ];

  it('passes the code, state and state cookie to the API, then sets its cookies and redirects home', async () => {
    const seen: { url: string; cookie: string | null }[] = [];
    const res = await completeSignIn(
      reqUrl('/auth/callback?code=abc&state=xyz', '__Host-ap_state=sig; other=1'),
      {
        apiOrigin: API,
        fetch: (url, init) => {
          seen.push({
            url: typeof url === 'string' ? url : url instanceof URL ? url.href : url.url,
            cookie: new Headers(init?.headers).get('cookie'),
          });
          return Promise.resolve(apiReply({ status: 'signed_in' }, 200, cookies));
        },
      },
    );
    expect(seen).toEqual([
      { url: `${API}/v1/auth/callback?code=abc&state=xyz`, cookie: '__Host-ap_state=sig' },
    ]);
    expect(res.status).toBe(303);
    expect(res.headers.get('location')).toBe('https://app.test/');
    expect(res.headers.getSetCookie()).toEqual(cookies);
  });

  it.each([
    ['link_pending', '/'],
    ['step_up_complete', '/'],
    ['totp_required', '/?step_up=totp'],
  ])('%s goes to %s', async (status, path) => {
    const res = await completeSignIn(reqUrl('/auth/callback?code=a&state=b'), {
      apiOrigin: API,
      fetch: () => Promise.resolve(apiReply({ status }, 200)),
    });
    expect(res.headers.get('location')).toBe(`https://app.test${path}`);
  });

  it.each([
    [{ status: 'signed_in', keep: true }, '/keep'],
    [{ status: 'link_pending', keep: true }, '/'],
  ])('T-869 AC 3: %o goes to %s, where nothing is saved yet', async (body, path) => {
    const res = await completeSignIn(reqUrl('/auth/callback?code=a&state=b'), {
      apiOrigin: API,
      fetch: () => Promise.resolve(apiReply(body, 200)),
    });
    expect(res.headers.get('location')).toBe(`https://app.test${path}`);
  });

  it('sends a failed sign-in to /login without echoing any API detail, and still clears cookies', async () => {
    const clear = '__Host-ap_state=; Max-Age=0; Path=/; Secure';
    const res = await completeSignIn(reqUrl('/auth/callback?code=a&state=b'), {
      apiOrigin: API,
      fetch: () =>
        Promise.resolve(
          apiReply({ error: { code: 'unauthenticated', message: 'secret detail' } }, 401, [clear]),
        ),
    });
    expect(res.headers.get('location')).toBe('https://app.test/login?reason=failed');
    expect(res.headers.getSetCookie()).toEqual([clear]);
  });

  it('rejects a missing or oversized code or state without calling the API', async () => {
    let calls = 0;
    const fetchSpy = () => {
      calls++;
      return Promise.resolve(apiReply({ status: 'signed_in' }, 200));
    };
    for (const q of ['', '?code=a', '?state=b', `?code=${'x'.repeat(513)}&state=b`]) {
      const res = await completeSignIn(reqUrl(`/auth/callback${q}`), {
        apiOrigin: API,
        fetch: fetchSpy,
      });
      expect(res.headers.get('location')).toBe('https://app.test/login?reason=failed');
    }
    expect(calls).toBe(0);
  });

  it('an unexpected API body fails closed', async () => {
    const res = await completeSignIn(reqUrl('/auth/callback?code=a&state=b'), {
      apiOrigin: API,
      fetch: () => Promise.resolve(apiReply({ status: 'admin' }, 200)),
    });
    expect(res.headers.get('location')).toBe('https://app.test/login?reason=failed');
  });
});
