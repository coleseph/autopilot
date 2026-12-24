import { describe, expect, it } from 'vitest';
import { apiOrigin, sameOrigin } from './api-origin.js';
import { fetchSession, forwardedCookies, SessionUnavailableError } from './api-session.js';

const ID = '0190f000-0000-7000-8000-00000000000a';
const ASK = { ask: true, answer: null, version: 1 };
const json = (body: unknown, status = 200) =>
  Promise.resolve(
    new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } }),
  );

describe('fetchSession', () => {
  const cookieHeader = '__Host-ap_session=abc; other=1; __Host-ap_ctx=def';

  it('forwards only the app cookies to /v1/auth/me and returns the session', async () => {
    const seen: { url: string; cookie: string | null }[] = [];
    const session = await fetchSession({
      apiOrigin: 'http://api.test:3001',
      cookieHeader,
      fetch: (url, init) => {
        seen.push({
          url: url instanceof URL ? url.href : typeof url === 'string' ? url : url.url,
          cookie: new Headers(init?.headers).get('cookie'),
        });
        return json({
          userId: ID,
          audience: 'web',
          stepUpFresh: false,
          aiAllowed: false,
          aiConsent: ASK,
          linkPending: false,
        });
      },
    });
    expect(session).toEqual({ userId: ID, linkPending: false, aiAsk: true, aiAllowed: false });
    expect(seen).toEqual([
      {
        url: 'http://api.test:3001/v1/auth/me',
        cookie: '__Host-ap_session=abc; __Host-ap_ctx=def',
      },
    ]);
  });

  it('carries the first name for the account label, and omits it when there is none', async () => {
    const named = await fetchSession({
      apiOrigin: 'http://api.test',
      cookieHeader,
      fetch: () =>
        json({
          userId: ID,
          audience: 'web',
          stepUpFresh: false,
          aiAllowed: false,
          aiConsent: ASK,
          linkPending: false,
          displayName: 'Ada',
        }),
    });
    expect(named).toEqual({
      userId: ID,
      linkPending: false,
      aiAsk: true,
      aiAllowed: false,
      displayName: 'Ada',
    });
    const bad = await fetchSession({
      apiOrigin: 'http://api.test',
      cookieHeader,
      fetch: () =>
        json({
          userId: ID,
          audience: 'web',
          stepUpFresh: false,
          aiAllowed: false,
          aiConsent: ASK,
          linkPending: false,
          displayName: '',
        }),
    });
    expect(bad).toBeNull();
  });

  it('reports a pending account link', async () => {
    const session = await fetchSession({
      apiOrigin: 'http://api.test',
      cookieHeader,
      fetch: () =>
        json({
          userId: ID,
          audience: 'web',
          stepUpFresh: false,
          aiAllowed: false,
          aiConsent: ASK,
          linkPending: true,
        }),
    });
    expect(session?.linkPending).toBe(true);
  });

  it('fails closed: no API, no cookie, 401, bad body and extension audience all mean no session', async () => {
    const base = { apiOrigin: 'http://api.test', cookieHeader };
    const unauth = { error: { code: 'unauthenticated', message: 'no', requestId: 'r' } };
    expect(await fetchSession({ ...base, apiOrigin: undefined })).toBeNull();
    expect(await fetchSession({ ...base, cookieHeader: 'other=1' })).toBeNull();
    expect(await fetchSession({ ...base, fetch: () => json(unauth, 401) })).toBeNull();
    expect(await fetchSession({ ...base, fetch: () => json({ nope: true }) })).toBeNull();
    expect(
      await fetchSession({
        ...base,
        fetch: () =>
          json({
            userId: ID,
            audience: 'extension',
            stepUpFresh: false,
            aiAllowed: false,
            aiConsent: ASK,
            linkPending: false,
          }),
      }),
    ).toBeNull();
  });

  it('tells "rate limited" and "API unavailable" apart from "signed out" (T-801)', async () => {
    const base = { apiOrigin: 'http://api.test', cookieHeader };
    const body = (code: string) => ({ error: { code, message: 'x', traceId: 'r' } });
    // Signed out stays null: 401, and any other client error grants nothing either.
    expect(
      await fetchSession({ ...base, fetch: () => json(body('unauthenticated'), 401) }),
    ).toBeNull();
    expect(await fetchSession({ ...base, fetch: () => json(body('forbidden'), 403) })).toBeNull();
    // A limit, an outage or a network failure is not a statement about the session: it throws,
    // so the caller shows a retry state and neither redirects to sign-in nor grants access.
    for (const res of [
      () => json(body('rate_limited'), 429),
      () => json(body('internal'), 500),
      () => json(body('unavailable'), 503),
    ]) {
      await expect(fetchSession({ ...base, fetch: res })).rejects.toBeInstanceOf(
        SessionUnavailableError,
      );
    }
    await expect(
      fetchSession({ ...base, fetch: () => Promise.reject(new Error('down')) }),
    ).rejects.toBeInstanceOf(SessionUnavailableError);
    // A load balancer's own 429 or 502 page is not JSON; it is still a limit or an outage.
    const html = (status: number) => () => Promise.resolve(new Response('<html>', { status }));
    await expect(fetchSession({ ...base, fetch: html(429) })).rejects.toMatchObject({
      reason: 'rate_limited',
    });
    await expect(fetchSession({ ...base, fetch: html(502) })).rejects.toMatchObject({
      reason: 'unavailable',
    });
  });

  it('forwardedCookies drops everything that is not an app cookie', () => {
    expect(forwardedCookies('a=1; __Host-ap_csrf=x; b=2')).toBe('__Host-ap_csrf=x');
    expect(forwardedCookies('')).toBe('');
  });
});

describe('api origin and same-origin check', () => {
  it('accepts a bare http(s) origin and rejects anything else', () => {
    expect(apiOrigin({ API_INTERNAL_ORIGIN: 'http://api.internal:3001' })).toBe(
      'http://api.internal:3001',
    );
    expect(apiOrigin({ API_INTERNAL_ORIGIN: 'https://api.example.test/' })).toBe(
      'https://api.example.test',
    );
    for (const bad of ['', 'ftp://x', 'http://u:p@x', 'http://x/path', 'not a url']) {
      expect(apiOrigin({ API_INTERNAL_ORIGIN: bad }), bad).toBeUndefined();
    }
    expect(apiOrigin({})).toBeUndefined();
  });
  it('sameOrigin needs an Origin that matches the Host', () => {
    const req = (h: Record<string, string>) =>
      new Request('http://app.test/auth/logout', { method: 'POST', headers: h });
    expect(sameOrigin(req({ origin: 'http://app.test', host: 'app.test' }))).toBe(true);
    expect(sameOrigin(req({ origin: 'http://evil.test', host: 'app.test' }))).toBe(false);
    expect(sameOrigin(req({ host: 'app.test' }))).toBe(false);
    expect(sameOrigin(req({ origin: 'null', host: 'app.test' }))).toBe(false);
  });
});
