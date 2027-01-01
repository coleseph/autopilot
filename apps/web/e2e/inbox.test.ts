/**
 * Inbox (T-723).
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

describe('inbox (T-723)', () => {
  const USER = '0190f000-0000-7000-8000-0000000000f1';
  const EVENT = '0190f000-0000-7000-8000-0000000000f2';
  let api: Server;
  let web: ChildProcess;
  let webBase = '';
  let gmail = { status: 'not_connected', mode: null as string | null };
  let undone = false;
  const calls: string[] = [];
  const bodies: unknown[] = [];

  const view = () => ({
    offered: true,
    connected: gmail.status === 'active',
    status: gmail.status,
    mode: gmail.mode,
    connectedAt: gmail.status === 'active' ? '2026-12-20T00:00:00.000Z' : null,
    lastSyncAt: null,
  });

  beforeAll(async () => {
    api = createHttpServer((req, res) => {
      res.setHeader('content-type', 'application/json');
      const url = req.url ?? '';
      const send = (status: number, v: unknown) => {
        res.statusCode = status;
        res.end(JSON.stringify(v));
      };
      calls.push(`${req.method ?? ''} ${url}`);
      let raw = '';
      req.on('data', (c: Buffer) => (raw += c.toString()));
      req.on('end', () => {
        const body = raw === '' ? undefined : (JSON.parse(raw) as unknown);
        if (body !== undefined) bodies.push(body);
        if (url === '/v1/auth/me') {
          send(200, {
            userId: USER,
            audience: 'web',
            stepUpFresh: false,
            aiAllowed: false,
            aiConsent: { ask: false, answer: 'declined', version: 1 },
            linkPending: false,
          });
        } else if (url === '/v1/inbox/gmail' && req.method === 'GET') {
          send(200, view());
        } else if (url === '/v1/inbox/gmail/connect' && req.method === 'POST') {
          send(200, { url: 'https://accounts.google.com/o/oauth2/v2/auth?state=abc' });
        } else if (url === '/v1/inbox/gmail/callback' && req.method === 'POST') {
          gmail = { status: 'active', mode: 'dry_run' };
          send(200, view());
        } else if (url === '/v1/inbox/gmail/mode' && req.method === 'PUT') {
          gmail.mode = (body as { mode: string }).mode;
          send(200, view());
        } else if (url.startsWith('/v1/inbox/gmail/activity?')) {
          send(200, {
            items: [
              {
                id: EVENT,
                senderDomain: 'acme.com',
                category: 'rejection',
                confidence: 0.97,
                method: 'rules',
                actionTaken: 'archive',
                dryRun: false,
                receivedAt: '2026-12-20T00:00:00.000Z',
                createdAt: '2026-12-20T00:00:00.000Z',
                undoneAt: undone ? '2026-12-20T00:05:00.000Z' : null,
                undoExpiresAt: '2099-01-01T00:00:00.000Z',
              },
            ],
          });
        } else if (url === `/v1/inbox/gmail/activity/${EVENT}/undo` && req.method === 'POST') {
          undone = true;
          send(200, { queued: true });
        } else if (url === '/v1/inbox/gmail' && req.method === 'DELETE') {
          gmail = { status: 'not_connected', mode: null };
          send(200, { disconnecting: true });
        } else {
          send(404, {});
        }
      });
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
    gmail = { status: 'not_connected', mode: null };
    undone = false;
    calls.length = 0;
    bodies.length = 0;
  });
  afterAll(() => {
    web.kill();
    api.close();
  });

  // Real cookies, not a header: the callback answers with a redirect, and Chromium drops a custom
  // Cookie header when it follows one.
  const signedIn = async () => {
    const context = await browser.newContext();
    await context.addCookies([
      {
        name: '__Host-ap_session',
        value: 'good',
        domain: '127.0.0.1',
        path: '/',
        secure: true,
        httpOnly: true,
      },
      { name: '__Host-ap_csrf', value: 'tok', domain: '127.0.0.1', path: '/', secure: true },
    ]);
    return context;
  };
  const axe = async (page: Page) =>
    (
      await new AxeBuilder({ page: await settled(page) })
        .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
        .analyze()
    ).violations.map((v) => `${v.id}: ${v.help}`);

  it('shows the disclosure before consent and sends the visitor to Google', async () => {
    const context = await signedIn();
    const page = await context.newPage();
    await page.route('https://accounts.google.com/**', (r) =>
      r.fulfill({ status: 200, contentType: 'text/html', body: '<p>google</p>' }),
    );
    await page.goto(`${webBase}/inbox`);
    await page
      .getByRole('heading', { name: 'Connect Gmail to sort your job-search email' })
      .waitFor();
    expect(await page.getByText(/never deletes, sends or forwards email/).count()).toBe(1);
    expect(await page.getByText(/Limited Use requirements/).count()).toBe(1);
    expect(await axe(page)).toEqual([]);
    await page.getByRole('button', { name: 'Continue to Google' }).click();
    await page.waitForURL('https://accounts.google.com/**');
    await context.close();
  });

  it('completes the connection from Google and starts in preview mode', async () => {
    const context = await signedIn();
    const page = await context.newPage();
    const landed = await page.goto(`${webBase}/inbox/callback?code=abc&state=st_1`);
    const redirect = await landed?.request().redirectedFrom()?.response();
    expect(redirect?.status()).toBe(303);
    expect(redirect?.headers()['cache-control']).toBe('no-store');
    expect(redirect?.headers()['referrer-policy']).not.toBe('unsafe-url');
    expect(redirect?.headers().location).toBe('/inbox?notice=connected');
    await page.getByText(/Gmail is connected/).waitFor();
    expect(bodies).toContainEqual({ code: 'abc', state: 'st_1' });
    expect(page.url()).not.toContain('code=');
    expect(await page.getByLabel(/Preview only/).isChecked()).toBe(true);
    expect(await axe(page)).toEqual([]);
    await context.close();
  });

  it('declined consent connects nothing', async () => {
    const context = await signedIn();
    const page = await context.newPage();
    await page.goto(`${webBase}/inbox/callback?error=access_denied`);
    await page.getByText('Gmail was not connected.').waitFor();
    expect(calls).not.toContain('POST /v1/inbox/gmail/callback');
    await context.close();
  });

  it('changes mode, undoes an action and disconnects', async () => {
    gmail = { status: 'active', mode: 'dry_run' };
    const context = await signedIn();
    const page = await context.newPage();
    await page.goto(`${webBase}/inbox`);
    await page.getByText('Sorted rejection from acme.com: archive').waitFor();
    await page.getByLabel(/Active: label/).check();
    await page.getByRole('button', { name: 'Save mode' }).click();
    await page.getByText('Mode saved.').waitFor();
    expect(bodies).toContainEqual({ mode: 'active' });
    await page.getByRole('button', { name: 'Undo' }).click();
    await page.getByText(/Undo queued/).waitFor();
    await page.getByText('Undone').waitFor();
    expect(await page.getByRole('button', { name: 'Undo' }).count()).toBe(0);
    expect(await axe(page)).toEqual([]);
    await page.getByRole('button', { name: 'Disconnect Gmail' }).click();
    await page.getByText(/Disconnecting\. Access is being revoked/).waitFor();
    expect(calls).toContain('DELETE /v1/inbox/gmail');
    await context.close();
  });
});
