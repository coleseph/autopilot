/**
 * Settings: security (T-723).
 * Moved out of shell.test.ts unchanged (T-720 follow-up); the build and server helpers are in
 * support/harness.ts.
 */
import AxeBuilder from '@axe-core/playwright';
import { type ChildProcess } from 'node:child_process';
import { createServer as createHttpServer, type Server } from 'node:http';
import { type Browser, chromium, type Page } from 'playwright';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { freePort, settled, startServer, waitFor } from './support/harness.js';

let browser: Browser;

beforeAll(async () => {
  browser = await chromium.launch();
});

afterAll(async () => {
  await browser.close();
});

describe('settings security (T-723)', () => {
  const USER = '0190f000-0000-7000-8000-0000000000b1';
  const DEVICE = '0190f000-0000-7000-8000-0000000000b2';
  let api: Server;
  let web: ChildProcess;
  let webBase = '';
  let sessions: { id: string; current: boolean }[] = [];
  let devices: string[] = [];
  const calls: string[] = [];

  beforeAll(async () => {
    api = createHttpServer((req, res) => {
      res.setHeader('content-type', 'application/json');
      const url = req.url ?? '';
      const send = (status: number, v: unknown) => {
        res.statusCode = status;
        res.end(JSON.stringify(v));
      };
      calls.push(`${req.method ?? ''} ${url}`);
      if (url === '/v1/auth/me') {
        send(200, {
          userId: USER,
          audience: 'web',
          stepUpFresh: false,
          aiAllowed: false,
          aiConsent: { ask: false, answer: 'declined', version: 1 },
          linkPending: false,
        });
      } else if (url === '/v1/auth/sessions' && req.method === 'GET') {
        send(200, {
          items: sessions.map((s) => ({
            id: s.id,
            current: s.current,
            createdAt: '2026-12-19T00:00:00.000Z',
            lastActiveAt: '2026-12-19T01:00:00.000Z',
            authMethod: 'passkey',
            device: s.current ? 'Chrome on macOS' : 'Safari on iPhone',
            ipPrefix: '203.0.113.0/24',
          })),
        });
      } else if (url === '/v1/auth/devices' && req.method === 'GET') {
        send(200, {
          items: devices.map((id) => ({
            pairingId: id,
            kind: 'extension',
            deviceLabel: 'Chrome extension',
            pairedAt: '2026-12-18T00:00:00.000Z',
            lastRefreshAt: '2026-12-19T00:00:00.000Z',
          })),
        });
      } else if (url === '/v1/auth/sessions/revoke-others' && req.method === 'POST') {
        if (!(req.headers.cookie ?? '').includes('__Host-ap_stepup=ok')) {
          send(403, {
            error: {
              code: 'step_up_required',
              message: 'Recent authentication required',
              traceId: 't',
            },
          });
        } else {
          sessions = sessions.filter((s) => s.current);
          send(200, { revoked: 1 });
        }
      } else if (url === '/v1/auth/step-up/challenge' && req.method === 'POST') {
        send(200, { challengeId: 'challenge-1' });
      } else if (url === '/v1/auth/step-up/verify' && req.method === 'POST') {
        res.setHeader('set-cookie', '__Host-ap_stepup=ok; Path=/; Secure; HttpOnly; Max-Age=300');
        send(200, { method: 'totp' });
      } else if (url.startsWith('/v1/auth/sessions/') && req.method === 'DELETE') {
        sessions = sessions.filter((s) => url !== `/v1/auth/sessions/${s.id}`);
        send(200, { ok: true });
      } else if (url.startsWith('/v1/auth/devices/') && req.method === 'DELETE') {
        devices = [];
        send(200, { ok: true });
      } else {
        send(404, {});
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
  beforeEach(() => {
    sessions = [
      { id: 'sess-current', current: true },
      { id: 'sess-other', current: false },
    ];
    devices = [DEVICE];
    calls.length = 0;
  });
  afterAll(() => {
    web.kill();
    api.close();
  });

  const signedIn = () =>
    browser.newContext({
      extraHTTPHeaders: { cookie: '__Host-ap_session=good; __Host-ap_csrf=tok' },
    });
  const axe = async (page: Page) =>
    (
      await new AxeBuilder({ page: await settled(page) })
        .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
        .analyze()
    ).violations.map((v) => `${v.id}: ${v.help}`);

  it('lists sessions and paired devices, marks this session, and has no axe violations', async () => {
    const context = await signedIn();
    const page = await context.newPage();
    await page.goto(`${webBase}/settings/security`);
    await page.getByRole('heading', { name: 'Where you are signed in' }).waitFor();
    expect(await page.getByText('This session', { exact: true }).count()).toBe(1);
    expect(await page.getByText('Safari on iPhone').count()).toBe(1);
    expect(await page.getByText('Chrome extension').count()).toBe(1);
    expect(await page.getByRole('button', { name: 'Sign out this session' }).count()).toBe(1);
    expect(await axe(page)).toEqual([]);
    await context.close();
  });

  it('signs out one other session and removes a device', async () => {
    const context = await signedIn();
    const page = await context.newPage();
    await page.goto(`${webBase}/settings/security`);
    await page.getByRole('button', { name: 'Sign out this session' }).click();
    await page.locator('main').getByRole('status').waitFor();
    expect(calls).toContain('DELETE /v1/auth/sessions/sess-other');
    await page.getByRole('button', { name: 'Remove this device' }).click();
    await page.getByText('That device can no longer use your account.').waitFor();
    expect(calls).toContain(`DELETE /v1/auth/devices/${DEVICE}`);
    await context.close();
  });

  it('asks for step-up when the API does, then resumes signing out the other sessions', async () => {
    const context = await signedIn();
    const page = await context.newPage();
    await page.goto(`${webBase}/settings/security`);
    await page.getByRole('button', { name: 'Sign out all other sessions' }).click();
    await page.getByRole('heading', { name: 'Confirm it is you' }).waitFor();
    expect(await axe(page)).toEqual([]);
    await page.getByRole('button', { name: 'Send me a code' }).click();
    await page.getByLabel(/Code from your authenticator app/).fill('123456');
    await page.getByRole('button', { name: /Confirm and sign out other sessions/ }).click();
    await page.getByText('Every other session is signed out.').waitFor();
    expect(sessions).toEqual([{ id: 'sess-current', current: true }]);
    await context.close();
  });
});
