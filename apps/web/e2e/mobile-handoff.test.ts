/**
 * The phone hand-off pages (T-902) in a real browser, against a fake API. The sign-in round trip
 * runs through the web's own /auth/login and /auth/callback; the provider's page is never loaded. The app's claimed link is https://app.test/m/callback, which Playwright
 * intercepts the way a phone would hand it to the app.
 *
 * Checked on every flow: no request the browser or the web server makes carries the code, the
 * state, the PKCE challenge or the step-up ticket; each page passes axe at 390 px.
 */
import AxeBuilder from '@axe-core/playwright';
import { type ChildProcess } from 'node:child_process';
import { createServer as createHttpServer, type Server } from 'node:http';
import { type Browser, type BrowserContext, chromium, type Page } from 'playwright';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { freePort, settled, startServer, waitFor } from './support/harness.js';

const LINK = 'https://app.test/m/callback';
/** The provider's sign-in page; the browser fakes it by sending straight back to the callback. */
const PROVIDER = 'https://api.workos.com/user_management/authorize';
const CHALLENGE = 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM';
const STATE = 'state_af0ifjsldkjAf0ifjsl';
const TICKET = 'Zm9vYmFyYmF6cXV4Zm9vYmFyYmF6cXV4Zm9vYmFyYmE';
const CODE = 'one_time_code_for_the_app_123';
const USER = '0190f000-0000-7000-8000-0000000009a1';
/** Strings that must never be in a URL any server sees. */
const SECRETS = [CODE, STATE, CHALLENGE, TICKET];

let browser: Browser;
let api: Server;
let web: ChildProcess;
let webBase = '';
const apiCalls: { method: string; url: string; body: string; cookie: string }[] = [];

const phone = { viewport: { width: 390, height: 844 } };

beforeAll(async () => {
  browser = await chromium.launch();
  api = createHttpServer((req, res) => {
    let raw = '';
    req.on('data', (c: Buffer) => (raw += c.toString()));
    req.on('end', () => {
      const url = req.url ?? '';
      const cookie = req.headers.cookie ?? '';
      apiCalls.push({ method: req.method ?? '', url, body: raw, cookie });
      res.setHeader('content-type', 'application/json');
      const send = (status: number, v: unknown, cookies: string[] = []) => {
        res.statusCode = status;
        if (cookies.length > 0) res.setHeader('set-cookie', cookies);
        res.end(JSON.stringify(v));
      };
      const signedIn = cookie.includes('__Host-ap_session=good');
      const path = url.split('?')[0];
      if (path === '/v1/auth/sign-in') {
        send(200, { authorizationUrl: `${PROVIDER}?client_id=x` });
      } else if (path === '/v1/auth/callback') {
        send(200, { status: 'signed_in' }, [
          '__Host-ap_session=good; Path=/; Secure; HttpOnly; SameSite=Lax',
          '__Host-ap_csrf=tok; Path=/; Secure; SameSite=Lax',
        ]);
      } else if (path === '/v1/auth/me') {
        if (!signedIn)
          send(401, { error: { code: 'unauthenticated', message: 'no', traceId: 't' } });
        else
          send(200, {
            userId: USER,
            audience: 'web',
            stepUpFresh: false,
            aiAllowed: false,
            aiConsent: { ask: false, answer: 'declined', version: 1 },
            linkPending: false,
          });
      } else if (path === '/v1/auth/mobile/pair/start') {
        // The hand-off session ends here (T-901 2.3): the API clears the session cookie.
        send(200, { code: CODE, expiresIn: 60 }, [
          '__Host-ap_session=; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=0',
        ]);
      } else if (path === '/v1/auth/step-up/challenge') {
        send(200, { challengeId: 'ch_1' });
      } else if (path === '/v1/auth/step-up/verify') {
        send(200, { method: 'totp' }, [
          '__Host-ap_stepup=grant; Path=/; Secure; HttpOnly; SameSite=Strict',
        ]);
      } else if (path === '/v1/auth/mobile/step-up/complete') {
        if (!cookie.includes('__Host-ap_stepup=grant'))
          send(403, { error: { code: 'step_up_required', message: 'no', traceId: 't' } });
        else send(200, { code: CODE, expiresIn: 60 });
      } else send(404, { error: { code: 'not_found', message: 'no', traceId: 't' } });
    });
  });
  const apiPort = await freePort();
  await new Promise<void>((r) => api.listen(apiPort, '127.0.0.1', r));
  const port = await freePort();
  // localhost, not 127.0.0.1: the web's redirects are built on the host `next start` reports.
  webBase = `http://localhost:${String(port)}`;
  web = startServer(port, {
    API_INTERNAL_ORIGIN: `http://127.0.0.1:${String(apiPort)}`,
    NEXT_PUBLIC_API_ORIGIN: `http://127.0.0.1:${String(apiPort)}`,
    AUTOPILOT_ENV: 'staging',
    CLIENT_ASSERTION_KEYS: `1:${Buffer.alloc(32, 3).toString('base64')}`,
    EXPORTS_DOWNLOAD_HOST: 'documents.example.test',
    MOBILE_REDIRECT_URIS: LINK,
    MOBILE_IOS_TEAM_ID: 'ABCDE12345',
    MOBILE_ANDROID_CERT_SHA256: Array.from({ length: 32 }, () => 'AB').join(':'),
  });
  await waitFor(webBase);
}, 120_000);

afterAll(async () => {
  web.kill();
  await new Promise((r) => api.close(r));
  await browser.close();
});

beforeEach(() => {
  apiCalls.length = 0;
});

const axe = async (page: Page) =>
  (
    await new AxeBuilder({ page: await settled(page) })
      .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
      .analyze()
  ).violations.map((v) => `${v.id}: ${v.help} ${JSON.stringify(v.nodes.map((n) => n.target))}`);

/** A browser context that records every request URL and catches the app's claimed link. */
async function phoneBrowser(signedIn = false): Promise<{
  context: BrowserContext;
  page: Page;
  urls: string[];
  referers: string[];
  returned: Promise<string>;
}> {
  const context = await browser.newContext(phone);
  if (signedIn) {
    const host = new URL(webBase).hostname;
    await context.addCookies([
      {
        name: '__Host-ap_session',
        value: 'good',
        domain: host,
        path: '/',
        secure: true,
        httpOnly: true,
      },
      { name: '__Host-ap_csrf', value: 'tok', domain: host, path: '/', secure: true },
    ]);
  }
  const urls: string[] = [];
  const referers: string[] = [];
  context.on('request', (r) => {
    urls.push(r.url());
    const ref = r.headers()['referer'];
    if (ref !== undefined) referers.push(ref);
  });
  let done: (u: string) => void = () => undefined;
  const returned = new Promise<string>((r) => (done = r));
  await context.route('https://app.test/**', (route) =>
    route.fulfill({ status: 200, body: 'app' }),
  );
  const page = await context.newPage();
  page.on('framenavigated', (f) => {
    if (f === page.mainFrame() && f.url().startsWith(LINK)) done(f.url());
  });
  return { context, page, urls, referers, returned };
}

/** No request URL, and no URL the fake API saw, carries a secret. */
function expectNoSecretInUrls(urls: string[]) {
  for (const s of SECRETS) {
    for (const u of urls) expect(u.split('#')[0], u).not.toContain(s);
    for (const c of apiCalls) expect(c.url, c.url).not.toContain(s);
  }
}

const fragment = (u: string) => Object.fromEntries(new URLSearchParams(new URL(u).hash.slice(1)));

describe('T-902 pairing a phone', () => {
  it('signed out: signs in, comes back, names the phone, and returns to the app with the code only in the fragment', async () => {
    const { context, page, urls, referers, returned } = await phoneBrowser();
    const request = new URLSearchParams({
      redirect_uri: LINK,
      code_challenge: CHALLENGE,
      state: STATE,
      device_label: 'Pixel 9',
    });
    // The provider's page is never loaded. Playwright cannot route a redirect hop, so the web's
    // /auth/login answer is caught instead: its cookies are kept, it must point at the provider, and
    // the browser then comes back the way the provider would send it.
    const toProvider = new Promise<string>((resolve) => {
      void context.route(
        (u) => u.pathname === '/auth/login',
        async (route) => {
          const res = await route.fetch({ maxRedirects: 0 });
          resolve(res.headers()['location'] ?? '');
          // A 200 with the same headers keeps the cookies; a browser ignores Location on a 200.
          await route.fulfill({ response: res, status: 200, body: '' });
        },
      );
    });
    await page.goto(`${webBase}/m/pair#${request.toString()}`);
    expect((await toProvider).startsWith(PROVIDER)).toBe(true);
    // The route answers inside the page's own navigation to /auth/login. Let that navigation finish
    // before starting the next one, or a slow runner sees the callback interrupted by it.
    await page.waitForURL((u) => u.pathname === '/auth/login');
    await page.goto(`${webBase}/auth/callback?code=c&state=s`);
    // The sign-in round trip runs and lands back on the page, request restored from the cookie.
    await page.getByRole('heading', { level: 1, name: 'Connect the Autopilot app' }).waitFor();
    expect(apiCalls.some((c) => c.url === '/v1/auth/sign-in?flow=mobile')).toBe(true);
    // The fragment is gone from the address bar and the pending cookie was used up.
    expect(new URL(page.url()).hash).toBe('');
    expect((await context.cookies()).map((c) => c.name)).not.toContain('__Host-ap_m_pending');
    expect(await page.getByLabel('Name for this phone').inputValue()).toBe('Pixel 9');
    expect(await axe(page)).toEqual([]);

    await page.getByLabel('Name for this phone').fill('Work phone');
    await page.getByRole('button', { name: 'Connect this phone' }).click();
    const back = await returned;
    expect(back.split('#')[0]).toBe(LINK);
    expect(fragment(back)).toEqual({ code: CODE, state: STATE });
    const start = apiCalls.find((c) => c.url === '/v1/auth/mobile/pair/start');
    expect(JSON.parse(start?.body ?? '{}')).toEqual({
      codeChallenge: CHALLENGE,
      redirectUri: LINK,
      deviceLabel: 'Work phone',
    });
    // The hand-off session's cookie was cleared on the browser.
    expect((await context.cookies()).find((c) => c.name === '__Host-ap_session')).toBeUndefined();
    expectNoSecretInUrls(urls);
    for (const r of referers) for (const s of SECRETS) expect(r).not.toContain(s);
    await context.close();
  });

  it("declining returns an error to the app, and a link that isn't exactly allowlisted is refused", async () => {
    const { context, page, returned } = await phoneBrowser(true);
    const base = { code_challenge: CHALLENGE, state: STATE };
    await page.goto(
      `${webBase}/m/pair#${new URLSearchParams({ ...base, redirect_uri: LINK }).toString()}`,
    );
    await page.getByRole('button', { name: "Don't connect" }).click();
    expect(fragment(await returned)).toEqual({ error: 'access_denied', state: STATE });

    const page2 = await context.newPage();
    await page2.goto(
      `${webBase}/m/pair#${new URLSearchParams({ ...base, redirect_uri: `${LINK}/` }).toString()}`,
    );
    await page2.getByRole('heading', { name: "This can't continue" }).waitFor();
    expect(await axe(page2)).toEqual([]);
    expect(apiCalls.some((c) => c.url.includes('/mobile/pair/start'))).toBe(false);
    await context.close();
  });

  it('opened without a request, it says to use the app; the pages are never stored and send no Referer', async () => {
    const { context, page } = await phoneBrowser();
    const res = await page.goto(`${webBase}/m/pair`);
    expect(res?.headers()['cache-control']).toContain('no-store');
    expect(res?.headers()['referrer-policy']).toBe('no-referrer');
    await page.getByRole('heading', { name: 'Open this from the Autopilot app' }).waitFor();
    expect(await axe(page)).toEqual([]);
    await context.close();
  });
});

describe('T-902 step-up for the app', () => {
  it('with an authenticator code: the ticket never reaches a URL, and the app gets its code', async () => {
    const { context, page, urls, returned } = await phoneBrowser(true);
    await page.goto(
      `${webBase}/m/step-up#${new URLSearchParams({ t: TICKET, redirect_uri: LINK, state: STATE }).toString()}`,
    );
    await page.getByRole('heading', { level: 1, name: 'Confirm it is you' }).waitFor();
    expect(await axe(page)).toEqual([]);
    // No grant yet: Continue asks to confirm first.
    await page.getByRole('button', { name: 'Continue' }).click();
    await page.getByRole('alert').filter({ hasText: 'Confirm it is you first.' }).waitFor();
    await page.getByRole('button', { name: 'Use an authenticator code' }).click();
    await page.getByLabel('Code from your authenticator app').fill('123456');
    expect(await axe(page)).toEqual([]);
    await page.getByRole('button', { name: 'Confirm' }).click();
    expect(fragment(await returned)).toEqual({ code: CODE, state: STATE });
    const complete = apiCalls.find(
      (c) => c.url === '/v1/auth/mobile/step-up/complete' && c.cookie.includes('stepup'),
    );
    expect(JSON.parse(complete?.body ?? '{}')).toEqual({ ticket: TICKET, redirectUri: LINK });
    expectNoSecretInUrls(urls);
    await context.close();
  });
});

describe('T-902 the return page', () => {
  it('offers one link back built from its fragment, shows no code, and sends nothing to a server', async () => {
    const { context, page, urls } = await phoneBrowser();
    const back = `${webBase}/m/callback#${new URLSearchParams({ code: CODE, state: STATE }).toString()}`;
    await page.goto(back);
    const link = page.getByRole('link', { name: 'Return to the app' });
    await link.waitFor();
    expect(await link.getAttribute('href')).toBe(back);
    expect(await page.locator('body').innerText()).not.toContain(CODE);
    expect(await axe(page)).toEqual([]);
    expectNoSecretInUrls(urls);
    await context.close();
  });
});

describe('T-902 app-link association files', () => {
  it.each(['/.well-known/apple-app-site-association', '/.well-known/assetlinks.json'])(
    '%s is JSON with a 200 and no redirect, and claims only the return path',
    async (path) => {
      const res = await fetch(`${webBase}${path}`, { redirect: 'manual' });
      expect(res.status).toBe(200);
      expect(res.headers.get('content-type')).toContain('application/json');
      const body = await res.text();
      expect(body).toContain('com.autopilotjobs.app.staging');
      expect(body).not.toContain('/m/pair');
    },
  );
});
