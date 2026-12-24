/**
 * Settings: data and privacy (T-723).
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

describe('settings data (T-723)', () => {
  const USER = '0190f000-0000-7000-8000-0000000000e1';
  const EXPORT_ID = '0190f000-0000-7000-8000-0000000000e2';
  let api: Server;
  let web: ChildProcess;
  let webBase = '';
  let exp: { status: string } | null = null;
  let deletion: { status: string; scheduledFor: string | null } = {
    status: 'none',
    scheduledFor: null,
  };
  const calls: string[] = [];
  const bodies: unknown[] = [];

  beforeAll(async () => {
    api = createHttpServer((req, res) => {
      res.setHeader('content-type', 'application/json');
      const url = req.url ?? '';
      const send = (status: number, v: unknown) => {
        res.statusCode = status;
        res.end(JSON.stringify(v));
      };
      const stepped = (req.headers.cookie ?? '').includes('__Host-ap_stepup=ok');
      const needStepUp = () => {
        send(403, {
          error: {
            code: 'step_up_required',
            message: 'Recent authentication required',
            traceId: 't',
          },
        });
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
      } else if (url === '/v1/privacy/deletion' && req.method === 'GET') {
        send(200, {
          ...deletion,
          requestedAt: deletion.status === 'none' ? null : '2026-12-20T00:00:00.000Z',
        });
      } else if (url === '/v1/privacy/exports/latest') {
        send(200, {
          export:
            exp === null
              ? null
              : {
                  exportId: EXPORT_ID,
                  status: exp.status,
                  requestedAt: '2026-12-20T00:00:00.000Z',
                  expiresAt: exp.status === 'ready' ? '2026-12-23T00:00:00.000Z' : null,
                },
        });
      } else if (url === '/v1/privacy/exports' && req.method === 'POST') {
        if (!stepped) {
          needStepUp();
          return;
        }
        exp = { status: 'queued' };
        send(200, {
          exportId: EXPORT_ID,
          status: 'queued',
          requestedAt: '2026-12-20T00:00:00.000Z',
          expiresAt: null,
        });
      } else if (url === `/v1/privacy/exports/${EXPORT_ID}/download` && req.method === 'POST') {
        if (!stepped) {
          needStepUp();
          return;
        }
        send(200, {
          url: 'https://exports.s3.amazonaws.com/archive.zip?sig=1',
          expiresAt: '2026-12-20T01:00:00.000Z',
        });
      } else if (url === '/v1/privacy/deletion' && req.method === 'POST') {
        let raw = '';
        req.on('data', (c: Buffer) => (raw += c.toString()));
        req.on('end', () => {
          if (!stepped) {
            needStepUp();
            return;
          }
          bodies.push(JSON.parse(raw) as unknown);
          deletion = { status: 'scheduled', scheduledFor: '2026-12-27T00:00:00.000Z' };
          send(200, { ...deletion, requestedAt: '2026-12-20T00:00:00.000Z' });
        });
      } else if (url === '/v1/privacy/deletion' && req.method === 'DELETE') {
        if (!stepped) {
          needStepUp();
          return;
        }
        deletion = { status: 'cancelled', scheduledFor: null };
        send(200, { ...deletion, requestedAt: '2026-12-20T00:00:00.000Z' });
      } else if (url === '/v1/auth/step-up/challenge' && req.method === 'POST') {
        send(200, { challengeId: 'challenge-1' });
      } else if (url === '/v1/auth/step-up/verify' && req.method === 'POST') {
        res.setHeader('set-cookie', '__Host-ap_stepup=ok; Path=/; Secure; HttpOnly; Max-Age=300');
        send(200, { method: 'totp' });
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
    exp = null;
    deletion = { status: 'none', scheduledFor: null };
    calls.length = 0;
    bodies.length = 0;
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
  const confirmIt = async (page: Page, button: RegExp) => {
    await page.getByRole('heading', { name: 'Confirm it is you' }).waitFor();
    await page.getByRole('button', { name: 'Send me a code' }).click();
    await page.getByLabel(/Code from your authenticator app/).fill('123456');
    await page.getByRole('button', { name: button }).click();
  };

  it('requests an export through step-up, then shows it is on its way', async () => {
    const context = await signedIn();
    const page = await context.newPage();
    await page.goto(`${webBase}/settings/data`);
    await page.getByRole('heading', { name: 'Export your data' }).waitFor();
    expect(await axe(page)).toEqual([]);
    await page.getByRole('button', { name: 'Request an export' }).click();
    await confirmIt(page, /Confirm and request my export/);
    await page.getByText('We are preparing your export.').waitFor();
    expect(await page.getByText('Waiting to start').count()).toBe(1);
    expect(await page.getByRole('button', { name: 'Request an export' }).count()).toBe(0);
    await context.close();
  });

  it('downloads a ready export through step-up', async () => {
    exp = { status: 'ready' };
    const context = await signedIn();
    const page = await context.newPage();
    await page.route('https://exports.s3.amazonaws.com/**', (r) =>
      r.fulfill({ status: 200, contentType: 'text/html', body: '<h1>archive</h1>' }),
    );
    await page.goto(`${webBase}/settings/data`);
    await page.getByRole('button', { name: 'Download my export' }).click();
    await confirmIt(page, /Confirm and download/);
    await page.waitForURL('https://exports.s3.amazonaws.com/**');
    await context.close();
  });

  it('schedules deletion with the typed word, shows the date and a cancel, and cancels', async () => {
    const context = await signedIn();
    const page = await context.newPage();
    await page.goto(`${webBase}/settings/data`);
    await page.getByLabel(/Type DELETE to confirm/).fill('DELETE');
    await page.getByRole('button', { name: 'Delete my account' }).click();
    await page.getByRole('heading', { name: 'Confirm it is you' }).waitFor();
    await page.getByRole('button', { name: 'Send me a code' }).click();
    await page.getByLabel(/Code from your authenticator app/).fill('123456');
    await page
      .locator('form', { hasText: 'Code from your authenticator app' })
      .getByLabel(/Type DELETE to confirm/)
      .fill('DELETE');
    await page.getByRole('button', { name: /Confirm and schedule deletion/ }).click();
    await page.getByText('Your account is scheduled for deletion.').first().waitFor();
    expect(await page.getByText(/Sun, 27 Dec 2026/).count()).toBeGreaterThan(0);
    expect(bodies).toEqual([{ confirm: 'DELETE' }]);
    expect(await axe(page)).toEqual([]);
    // The step-up just done is still fresh, so cancelling goes straight through.
    await page.getByRole('button', { name: 'Cancel deletion' }).click();
    await page.getByText('Deletion cancelled. Your account stays.').waitFor();
    await context.close();
  });

  it('does not schedule deletion without the typed word', async () => {
    const context = await signedIn();
    const page = await context.newPage();
    await page.goto(`${webBase}/settings/data`);
    await page.getByLabel(/Type DELETE to confirm/).fill('please');
    await page.getByRole('button', { name: 'Delete my account' }).click();
    await page.locator('main').getByRole('alert').waitFor();
    expect(calls.some((c) => c.startsWith('POST /v1/privacy/deletion'))).toBe(false);
    await context.close();
  });
});
