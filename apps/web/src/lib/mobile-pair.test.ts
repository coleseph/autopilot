import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { APP_LINK_EXCLUDES, APP_LINK_PATHS } from '@autopilot/app-client/app-links';
import { completeSignIn, startSignIn } from './auth-flow.js';
import {
  appleAppSiteAssociation,
  assetLinks,
  associationResponse,
  claimedPaths,
  MOBILE_APP_ID_BASE,
  MOBILE_GMAIL_RETURN_PATH,
  mobileAppId,
} from './mobile-association.js';
import {
  consumePending,
  decodePending,
  encodePending,
  parseHandoff,
  PENDING_COOKIE,
  pendingCookie,
  resumeLocation,
  returnUrl,
  type Handoff,
} from './mobile-pair.js';
import { mobileRedirectAllowlist, mobileRedirectBootProblem } from './mobile-redirects.js';

const LINK = 'https://app.autopilot.test/m/callback';
const ALLOW = mobileRedirectAllowlist(LINK);
const CHALLENGE = 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM';
const STATE = 'af0ifjsldkjAf0ifjsldkj';
const TICKET = 'Zm9vYmFyYmF6cXV4Zm9vYmFyYmF6cXV4Zm9vYmFyYmE';
const pair = {
  redirect_uri: LINK,
  code_challenge: CHALLENGE,
  state: STATE,
  device_label: 'Pixel 9',
};
const stepUp = { redirect_uri: LINK, t: TICKET, state: STATE };

const ok = (r: ReturnType<typeof parseHandoff>): Handoff => {
  if (!r.ok) throw new Error(r.reason);
  return r.handoff;
};

describe('T-902 the return link allowlist', () => {
  it('keeps only exact https entries, as the API does', () => {
    const allow = mobileRedirectAllowlist(
      [
        LINK,
        'http://app.autopilot.test/m/callback',
        'https://app.autopilot.test/m/callback?x=1',
        'https://app.autopilot.test/m/callback#x',
        'https://user@app.autopilot.test/m/callback',
        'autopilot://callback',
        'https://APP.autopilot.test/m/other',
      ].join(','),
    );
    expect([...allow]).toEqual([LINK]);
    expect(mobileRedirectAllowlist('none').size).toBe(0);
    expect(mobileRedirectAllowlist(undefined).size).toBe(0);
  });

  it.each([
    ['a trailing slash', `${LINK}/`],
    ['a different case', 'https://app.autopilot.test/M/callback'],
    ['a different host case', 'https://APP.autopilot.test/m/callback'],
    ['an added query', `${LINK}?next=evil`],
    ['an added fragment', `${LINK}#x`],
    ['userinfo', 'https://evil@app.autopilot.test/m/callback'],
    ['another port', 'https://app.autopilot.test:444/m/callback'],
    ['a path that only starts like the entry', `${LINK}x`],
    ['an encoded variant', 'https://app.autopilot.test/m/%63allback'],
  ])('refuses %s: the match is exact, with no normalising', (_n, redirect) => {
    for (const [kind, params] of [
      ['pair', pair],
      ['step-up', stepUp],
    ] as const)
      expect(parseHandoff(kind, { ...params, redirect_uri: redirect }, ALLOW)).toEqual({
        ok: false,
        reason: 'redirect_not_allowed',
      });
  });

  it('prod must name its app links or say none, and an entry that does not parse refuses to boot', () => {
    expect(mobileRedirectBootProblem({ AUTOPILOT_ENV: 'prod' })).toMatch(/required/);
    expect(
      mobileRedirectBootProblem({ AUTOPILOT_ENV: 'prod', MOBILE_REDIRECT_URIS: 'none' }),
    ).toBeNull();
    expect(
      mobileRedirectBootProblem({ AUTOPILOT_ENV: 'prod', MOBILE_REDIRECT_URIS: LINK }),
    ).toBeNull();
    expect(mobileRedirectBootProblem({ AUTOPILOT_ENV: 'staging' })).toBeNull();
    expect(
      mobileRedirectBootProblem({
        AUTOPILOT_ENV: 'staging',
        MOBILE_REDIRECT_URIS: `${LINK},${LINK}?x`,
      }),
    ).toMatch(/exact https/);
  });
});

describe('T-902 hand-off requests', () => {
  it('reads a pairing and a step-up request', () => {
    expect(ok(parseHandoff('pair', pair, ALLOW))).toEqual({
      kind: 'pair',
      redirectUri: LINK,
      codeChallenge: CHALLENGE,
      state: STATE,
      deviceLabel: 'Pixel 9',
    });
    expect(ok(parseHandoff('step-up', stepUp, ALLOW))).toEqual({
      kind: 'step-up',
      redirectUri: LINK,
      ticket: TICKET,
      state: STATE,
    });
  });

  it.each([
    ['a short state', { ...pair, state: 'short' }],
    ['a bad challenge', { ...pair, code_challenge: 'x' }],
    ['a missing challenge', { ...pair, code_challenge: undefined }],
    ['a non-string value', { ...pair, state: ['a'] }],
  ])('refuses %s', (_n, params) => {
    expect(parseHandoff('pair', params, ALLOW)).toEqual({ ok: false, reason: 'invalid' });
  });

  it('drops a device label with control characters', () => {
    const h = ok(parseHandoff('pair', { ...pair, device_label: 'a\u0007b' }, ALLOW));
    expect(h.kind === 'pair' && h.deviceLabel).toBeNull();
  });

  it('returns over the allowlisted link with code and state only in the fragment', () => {
    const h = ok(parseHandoff('pair', pair, ALLOW));
    const back = new URL(returnUrl(h, { code: 'one-time' }));
    expect(back.origin + back.pathname).toBe(LINK);
    expect(back.search).toBe('');
    expect(Object.fromEntries(new URLSearchParams(back.hash.slice(1)))).toEqual({
      code: 'one-time',
      state: STATE,
    });
    const no = new URL(returnUrl(h, { error: 'access_denied' }));
    expect(no.search).toBe('');
    expect(no.hash).toBe(`#error=access_denied&state=${STATE}`);
  });
});

describe('T-902 the pending request across sign-in', () => {
  const h = ok(parseHandoff('pair', pair, ALLOW));

  it('is bound to its kind: a step-up cookie never finishes a pairing', () => {
    const su = ok(parseHandoff('step-up', stepUp, ALLOW));
    expect(decodePending(encodePending(su), 'pair', ALLOW)).toBeNull();
    expect(decodePending(encodePending(h), 'step-up', ALLOW)).toBeNull();
    expect(decodePending(encodePending(h), 'pair', ALLOW)).toEqual(h);
  });

  it('is checked again on read: a link no longer allowed, or a forged value, gives nothing', () => {
    expect(consumePending(encodePending(h), mobileRedirectAllowlist('none'))).toBeNull();
    const forged = Buffer.from(
      JSON.stringify({ k: 'pair', ...pair, redirect_uri: 'https://evil.test/m/callback' }),
    ).toString('base64url');
    expect(consumePending(forged, ALLOW)).toBeNull();
    expect(consumePending('not-base64-json', ALLOW)).toBeNull();
  });

  it('the cookie is host-only, httpOnly and short-lived, and clearing it expires it', () => {
    expect(pendingCookie(h)).toMatch(
      new RegExp(
        `^${PENDING_COOKIE}=[A-Za-z0-9_-]+; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=600$`,
      ),
    );
    expect(pendingCookie(null)).toBe(
      `${PENDING_COOKIE}=; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=0`,
    );
  });

  it('resumes the page with the request back in the fragment, never the query', () => {
    const at = new URL(resumeLocation(h), 'https://app.autopilot.test');
    expect(at.pathname).toBe('/m/pair');
    expect(at.search).toBe('');
    expect(
      ok(parseHandoff('pair', Object.fromEntries(new URLSearchParams(at.hash.slice(1))), ALLOW)),
    ).toEqual(h);
  });
});

describe('T-902 sign-in round trip (completeSignIn)', () => {
  const API = 'http://api.test:3001';
  const reply = (status: string) =>
    Promise.resolve(
      new Response(JSON.stringify({ status }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }),
    );
  const callback = (cookie: string) =>
    new Request('https://app.autopilot.test/auth/callback?code=c&state=s', { headers: { cookie } });
  const h = ok(parseHandoff('pair', pair, ALLOW));

  it('consumes the pending request: back to the page once, and the cookie is cleared', async () => {
    const res = await completeSignIn(callback(`${PENDING_COOKIE}=${encodePending(h)}`), {
      apiOrigin: API,
      mobileRedirectUris: LINK,
      fetch: () => reply('signed_in'),
    });
    expect(res.headers.get('location')).toBe(`https://app.autopilot.test${resumeLocation(h)}`);
    expect(res.headers.getSetCookie()).toContain(pendingCookie(null));
    // A replay without the cookie (it was cleared) goes to the normal destination.
    const again = await completeSignIn(callback(''), {
      apiOrigin: API,
      mobileRedirectUris: LINK,
      fetch: () => reply('signed_in'),
    });
    expect(again.headers.get('location')).toBe('https://app.autopilot.test/');
  });

  it('clears a pending request that no longer checks out, and a link that awaits confirmation goes home', async () => {
    const stale = await completeSignIn(callback(`${PENDING_COOKIE}=${encodePending(h)}`), {
      apiOrigin: API,
      mobileRedirectUris: 'none',
      fetch: () => reply('signed_in'),
    });
    expect(stale.headers.get('location')).toBe('https://app.autopilot.test/');
    expect(stale.headers.getSetCookie()).toContain(pendingCookie(null));
    const link = await completeSignIn(callback(`${PENDING_COOKIE}=${encodePending(h)}`), {
      apiOrigin: API,
      mobileRedirectUris: LINK,
      fetch: () => reply('link_pending'),
    });
    expect(link.headers.get('location')).toBe('https://app.autopilot.test/');
    expect(link.headers.getSetCookie()).toContain(pendingCookie(null));
  });

  it('T-991 AC 1: a sign-up asked for a code keeps the phone hand-off for the next try', async () => {
    const res = await completeSignIn(callback(`${PENDING_COOKIE}=${encodePending(h)}`), {
      apiOrigin: API,
      mobileRedirectUris: LINK,
      fetch: () => reply('invite_required'),
    });
    expect(res.headers.get('location')).toBe(
      'https://app.autopilot.test/login?reason=invite&flow=mobile',
    );
    expect(res.headers.getSetCookie()).toContain(pendingCookie(h));
    expect(res.headers.getSetCookie()).not.toContain(pendingCookie(null));
  });

  it('forwards only the closed hand-off and step-up values to the API sign-in', async () => {
    const seen: string[] = [];
    const fetch = (input: RequestInfo | URL) => {
      seen.push(input instanceof Request ? input.url : input.toString());
      return Promise.resolve(
        new Response(
          JSON.stringify({
            authorizationUrl: 'https://api.workos.com/user_management/authorize?state=s',
          }),
          {
            status: 200,
          },
        ),
      );
    };
    await startSignIn(new Request('https://app.autopilot.test/auth/login?flow=mobile'), {
      apiOrigin: API,
      fetch,
    });
    await startSignIn(new Request('https://app.autopilot.test/auth/login?flow=evil&stepUp=1'), {
      apiOrigin: API,
      fetch,
    });
    expect(seen).toEqual([`${API}/v1/auth/sign-in?flow=mobile`, `${API}/v1/auth/sign-in`]);
  });
});

describe('T-902 app-link association files', () => {
  const FP = Array.from({ length: 32 }, (_, i) =>
    i.toString(16).padStart(2, '0').toUpperCase(),
  ).join(':');
  const env = (AUTOPILOT_ENV: string) => ({
    AUTOPILOT_ENV,
    MOBILE_REDIRECT_URIS: `${LINK},https://app.autopilot.test/m/callback2`,
    MOBILE_IOS_TEAM_ID: 'ABCDE12345',
    MOBILE_ANDROID_CERT_SHA256: FP.toLowerCase(),
  });

  it('the app id base matches the mobile app build variants', () => {
    const variants = readFileSync(
      join(__dirname, '../../../mobile/src/config/variants.ts'),
      'utf8',
    );
    expect(variants).toContain(`export const APP_ID_BASE = '${MOBILE_APP_ID_BASE}';`);
  });

  it('T-926: the Gmail return path matches the one the app claims', () => {
    const variants = readFileSync(
      join(__dirname, '../../../mobile/src/config/variants.ts'),
      'utf8',
    );
    expect(variants).toContain(`export const GMAIL_RETURN_PATH = '${MOBILE_GMAIL_RETURN_PATH}';`);
  });

  it.each([
    ['dev', `${MOBILE_APP_ID_BASE}.dev`],
    ['staging', `${MOBILE_APP_ID_BASE}.staging`],
    ['prod', MOBILE_APP_ID_BASE],
  ])('%s claims only the exact return paths for its own app id', (name, appId) => {
    expect(mobileAppId(env(name))).toBe(appId);
    expect(appleAppSiteAssociation(env(name))).toEqual({
      applinks: {
        details: [
          {
            appIDs: [`ABCDE12345.${appId}`],
            components: [
              { '/': '/m/callback', comment: 'Return to the app after a hand-off' },
              { '/': '/m/callback2', comment: 'Return to the app after a hand-off' },
              { '/': '/m/gmail-return', comment: 'Return to the app after a hand-off' },
              ...APP_LINK_EXCLUDES.map((p) => ({
                '/': p,
                exclude: true,
                comment: 'Stays in the browser',
              })),
              ...APP_LINK_PATHS.map((p) => ({
                '/': p,
                comment: 'Opens the same screen in the app',
              })),
            ],
          },
        ],
      },
    });
    expect(assetLinks(env(name))).toEqual([
      {
        relation: ['delegate_permission/common.handle_all_urls'],
        target: { namespace: 'android_app', package_name: appId, sha256_cert_fingerprints: [FP] },
      },
    ]);
  });

  it('never claims the hand-off pages or a wildcard', () => {
    const paths = claimedPaths({
      MOBILE_REDIRECT_URIS: `${LINK},https://app.autopilot.test/m/*,https://app.autopilot.test/`,
    });
    // The sign-in return, plus the Gmail return the phone's connect ends on (T-926).
    expect(paths).toEqual(['/m/callback', '/m/gmail-return']);
    expect(paths).not.toContain('/m/pair');
    expect(paths).not.toContain('/m/gmail-start');
    expect(claimedPaths({ MOBILE_REDIRECT_URIS: 'none' })).toEqual([]);
  });

  it('is not served without a team id, a fingerprint, a known environment or a return link', () => {
    expect(appleAppSiteAssociation({ ...env('prod'), MOBILE_IOS_TEAM_ID: undefined })).toBeNull();
    expect(appleAppSiteAssociation({ ...env('prod'), MOBILE_IOS_TEAM_ID: 'short' })).toBeNull();
    expect(assetLinks({ ...env('prod'), MOBILE_ANDROID_CERT_SHA256: 'AB:CD' })).toBeNull();
    expect(appleAppSiteAssociation({ ...env('prod'), MOBILE_REDIRECT_URIS: 'none' })).toBeNull();
    expect(mobileAppId({ AUTOPILOT_ENV: 'qa' })).toBeNull();
  });

  it('is served as JSON with a 200, never a redirect, and 404 when off', async () => {
    const on = associationResponse(appleAppSiteAssociation(env('staging')));
    expect(on.status).toBe(200);
    expect(on.headers.get('content-type')).toBe('application/json');
    expect(on.headers.get('location')).toBeNull();
    expect(JSON.parse(await on.text())).toHaveProperty('applinks');
    expect(associationResponse(null).status).toBe(404);
  });
});
