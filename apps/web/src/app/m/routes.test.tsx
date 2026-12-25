/** T-902: the app-link association routes, the callback page and the sign-in callback route. */
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { APP_LINK_EXCLUDES, APP_LINK_PATHS } from '@autopilot/app-client/app-links';

const mocks = vi.hoisted(() => ({ completeSignIn: vi.fn() }));
vi.mock('../../lib/auth-flow.js', () => ({ completeSignIn: mocks.completeSignIn }));
vi.mock('../../lib/api-origin.js', () => ({ apiOrigin: () => 'http://api.internal' }));

const aasa = await import('../.well-known/apple-app-site-association/route.js');
const assetlinks = await import('../.well-known/assetlinks.json/route.js');
const callback = await import('../auth/callback/route.js');
const { ReturnToApp } = await import('./callback/return-client.js');
const pairPage = await import('./pair/page.js');
const stepUpPage = await import('./step-up/page.js');
const callbackPage = await import('./callback/page.js');
const { default: HandoffLayout } = await import('./layout.js');

const LINK = 'https://app.autopilot.test/m/callback';
const FP = Array.from({ length: 32 }, (_, i) => i.toString(16).padStart(2, '0').toUpperCase()).join(
  ':',
);

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('T-902 association routes', () => {
  it('serve JSON for a configured build, uncached for long and never redirected', async () => {
    vi.stubEnv('AUTOPILOT_ENV', 'prod');
    vi.stubEnv('MOBILE_REDIRECT_URIS', LINK);
    vi.stubEnv('MOBILE_IOS_TEAM_ID', 'ABCDE12345');
    vi.stubEnv('MOBILE_ANDROID_CERT_SHA256', FP);
    for (const res of [aasa.GET(), assetlinks.GET()]) {
      expect(res.status).toBe(200);
      expect(res.headers.get('content-type')).toBe('application/json');
      expect(res.headers.get('cache-control')).toBe('public, max-age=300');
    }
    const ios = (await aasa.GET().json()) as { applinks: { details: { components: object[] }[] } };
    expect(ios.applinks.details[0]?.components).toEqual([
      { '/': '/m/callback', comment: 'Return to the app after a hand-off' },
      { '/': '/m/gmail-return', comment: 'Return to the app after a hand-off' },
      ...APP_LINK_EXCLUDES.map((p) => ({ '/': p, exclude: true, comment: 'Stays in the browser' })),
      ...APP_LINK_PATHS.map((p) => ({ '/': p, comment: 'Opens the same screen in the app' })),
    ]);
    const android = (await assetlinks.GET().json()) as {
      target: { sha256_cert_fingerprints: string[] };
    }[];
    expect(android[0]?.target.sha256_cert_fingerprints).toEqual([FP]);
    expect(aasa.dynamic).toBe('force-dynamic');
    expect(assetlinks.dynamic).toBe('force-dynamic');
  });

  it('answer 404 when mobile pairing is off', () => {
    vi.stubEnv('AUTOPILOT_ENV', 'prod');
    vi.stubEnv('MOBILE_REDIRECT_URIS', 'none');
    expect(aasa.GET().status).toBe(404);
    expect(assetlinks.GET().status).toBe(404);
  });
});

describe('T-902 sign-in callback route', () => {
  it('passes the allowlist to completeSignIn, so a mobile sign-in can resume its request', async () => {
    vi.stubEnv('MOBILE_REDIRECT_URIS', LINK);
    mocks.completeSignIn.mockResolvedValue(new Response(null, { status: 303 }));
    const req = new Request('https://app.autopilot.test/auth/callback?code=x');
    expect((await callback.GET(req)).status).toBe(303);
    expect(mocks.completeSignIn).toHaveBeenCalledWith(req, {
      apiOrigin: 'http://api.internal',
      mobileRedirectUris: LINK,
    });
  });
});

describe('T-902 return page', () => {
  it('renders the plain message before the fragment is read, with no code on the page', () => {
    const html = renderToStaticMarkup(<ReturnToApp />);
    expect(html).toContain('Return to the app');
    expect(html).toContain('Go back to the Autopilot app on your phone.');
    expect(html).not.toContain('href');
  });
});

describe('T-902 hand-off pages', () => {
  it('each page is dynamic, titled, and renders its entry inside the bare layout', () => {
    expect([pairPage, stepUpPage, callbackPage].map((p) => p.dynamic)).toEqual([
      'force-dynamic',
      'force-dynamic',
      'force-dynamic',
    ]);
    expect(pairPage.metadata.title).toBe('Connect the Autopilot app');
    expect(callbackPage.metadata.title).toBe('Return to the app');
    expect(typeof stepUpPage.metadata.title).toBe('string');
    const html = renderToStaticMarkup(
      <HandoffLayout>
        <pairPage.default />
        <stepUpPage.default />
        <callbackPage.default />
      </HandoffLayout>,
    );
    expect(html.startsWith('<main id="main" class="ap-shell__main">')).toBe(true);
    expect(html.match(/Checking…/gu)).toHaveLength(2);
    expect(html).toContain('Go back to the Autopilot app on your phone.');
  });
});
