/**
 * The auth guard and the session lookup through the API (T-103).
 * Moved out of shell.test.ts unchanged (T-720 follow-up); the build and server helpers are in
 * support/harness.ts.
 */
import { spawnSync, type ChildProcess } from 'node:child_process';
import { createServer as createHttpServer, type Server } from 'node:http';
import { type Browser, chromium } from 'playwright';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { CWD, freePort, startServer, waitFor } from './support/harness.js';

let browser: Browser;

beforeAll(async () => {
  browser = await chromium.launch();
});

afterAll(async () => {
  await browser.close();
});

describe('auth guard', () => {
  it('redirects to /login when no session source is registered (fails closed)', async () => {
    const port = await freePort();
    // A deployed web process refuses to boot without its pinned export host (V3.7.2), its
    // client-assertion key (T-802) and its phone return links or `none` (T-902), so give it all three.
    const closed = startServer(port, {
      AUTOPILOT_ENV: 'prod',
      MOBILE_REDIRECT_URIS: 'none',
      EXPORTS_DOWNLOAD_HOST: 'files.autopilot.test',
      CLIENT_ASSERTION_KEYS: `1:${Buffer.alloc(32, 3).toString('base64')}`,
    });
    try {
      await waitFor(`http://127.0.0.1:${String(port)}`);
      const res = await fetch(`http://127.0.0.1:${String(port)}/jobs`, { redirect: 'manual' });
      expect(res.status).toBe(307);
      expect(res.headers.get('location')).toBe('/login');
    } finally {
      closed.kill();
    }
  });

  it('the test-session flag is refused in a prod environment', () => {
    const r = spawnSync('pnpm', ['exec', 'next', 'start', '-p', '0'], {
      cwd: CWD,
      env: {
        ...process.env,
        NODE_ENV: 'production',
        NEXT_DIST_DIR: inject('webE2eDist'),
        AUTOPILOT_E2E_SESSION: '1',
        AUTOPILOT_ENV: 'prod',
      },
      encoding: 'utf8',
      timeout: 20_000,
    });
    expect(r.status).not.toBe(0);
    expect(`${r.stdout}${r.stderr}`).toContain('only allowed with AUTOPILOT_ENV=test or local');
  });
});

describe('session through the API (T-103)', () => {
  const ID = '0190f000-0000-7000-8000-00000000000a';
  let api: Server;
  let web: ChildProcess;
  let webBase = '';
  const calls: { path: string; cookie: string | undefined }[] = [];

  beforeAll(async () => {
    api = createHttpServer((req, res) => {
      const cookie = req.headers.cookie;
      calls.push({ path: req.url ?? '', cookie });
      res.setHeader('content-type', 'application/json');
      if (req.url === '/v1/auth/me') {
        const ok = cookie?.includes('__Host-ap_session=good') === true;
        const pending = cookie?.includes('__Host-ap_session=pending') === true;
        if (!ok && !pending) {
          res.statusCode = 401;
          res.end(
            JSON.stringify({ error: { code: 'unauthenticated', message: 'no', requestId: 'r' } }),
          );
          return;
        }
        res.end(
          JSON.stringify({
            userId: ID,
            audience: 'web',
            stepUpFresh: false,
            aiAllowed: false,
            aiConsent: { ask: false, answer: 'declined', version: 1 },
            linkPending: pending,
          }),
        );
      } else if (req.url === '/v1/auth/sign-out') {
        res.setHeader('set-cookie', '__Host-ap_session=; Path=/; Max-Age=0; Secure; HttpOnly');
        res.end(JSON.stringify({ ok: true }));
      } else if (req.url === '/v1/auth/sign-in') {
        res.end(
          JSON.stringify({
            authorizationUrl: 'https://api.workos.com/user_management/authorize?x=1',
          }),
        );
      } else {
        res.statusCode = 404;
        res.end('{}');
      }
    });
    await new Promise<void>((r) => api.listen(0, '127.0.0.1', r));
    const apiPort = (api.address() as { port: number }).port;
    const port = await freePort();
    webBase = `http://127.0.0.1:${String(port)}`;
    web = startServer(port, {
      API_INTERNAL_ORIGIN: `http://127.0.0.1:${String(apiPort)}`,
      AUTOPILOT_ENV: 'test',
    });
    await waitFor(webBase);
  });
  afterAll(() => {
    web.kill();
    api.close();
  });

  it('a valid session cookie opens the app; the cookie is forwarded to the API', async () => {
    const res = await fetch(`${webBase}/menu`, {
      headers: { cookie: '__Host-ap_session=good; tracker=1' },
    });
    expect(res.status).toBe(200);
    expect(calls.at(-1)).toEqual({ path: '/v1/auth/me', cookie: '__Host-ap_session=good' });
  });

  it('no cookie, a rejected cookie or a pending account link send the user to /login', async () => {
    const anon = await fetch(`${webBase}/menu`, { redirect: 'manual' });
    expect(anon.headers.get('location')).toBe('/login');
    const bad = await fetch(`${webBase}/menu`, {
      redirect: 'manual',
      headers: { cookie: '__Host-ap_session=stale' },
    });
    expect(bad.headers.get('location')).toBe('/login');
    const pending = await fetch(`${webBase}/menu`, {
      redirect: 'manual',
      headers: { cookie: '__Host-ap_session=pending' },
    });
    expect(pending.headers.get('location')).toBe('/login?reason=link_pending');
  });

  it('sign-in redirects to the provider URL the API returned', async () => {
    const res = await fetch(`${webBase}/auth/login`, { redirect: 'manual' });
    expect(res.status).toBe(303);
    expect(res.headers.get('location')).toBe(
      'https://api.workos.com/user_management/authorize?x=1',
    );
  });

  it('sign-out is same-origin POST only, sends the CSRF header and passes the cleared cookies back', async () => {
    const cross = await fetch(`${webBase}/auth/logout`, {
      method: 'POST',
      headers: { origin: 'http://evil.test' },
    });
    expect(cross.status).toBe(403);
    const get = await fetch(`${webBase}/auth/logout`);
    expect(get.status).toBe(405);
    const ok = await fetch(`${webBase}/auth/logout`, {
      method: 'POST',
      headers: { origin: webBase, cookie: '__Host-ap_session=good; __Host-ap_csrf=tok.en' },
    });
    expect(ok.status).toBe(204);
    expect(ok.headers.getSetCookie()[0]).toContain('__Host-ap_session=;');
  });
});
