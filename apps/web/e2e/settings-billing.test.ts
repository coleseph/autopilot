/**
 * Settings: billing (T-723).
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

describe('settings billing (T-723)', () => {
  const USER = '0190f000-0000-7000-8000-0000000000c1';
  let api: Server;
  let web: ChildProcess;
  let webBase = '';
  let plan: 'free' | 'pro' = 'free';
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
      } else if (url === '/v1/billing' && req.method === 'GET') {
        send(200, {
          plan,
          catalogVersion: 1,
          entitlements:
            plan === 'pro'
              ? { dailyCap: 10, weeklyCap: 50, voiceMinutesMonth: 120, agentDraftsWeek: 20 }
              : { dailyCap: 3, weeklyCap: 10, voiceMinutesMonth: 10, agentDraftsWeek: 3 },
          subscription:
            plan === 'pro'
              ? {
                  status: 'active',
                  periodEnd: '2027-01-19T00:00:00.000Z',
                  cancelAtPeriodEnd: false,
                }
              : null,
          purchaseLinks: { ios: true, android: true },
        });
      } else if (url === '/v1/billing/checkout' && req.method === 'POST') {
        send(200, { url: 'https://checkout.stripe.com/c/pay/cs_test_1' });
      } else if (url === '/v1/billing/portal' && req.method === 'POST') {
        if (!(req.headers.cookie ?? '').includes('__Host-ap_stepup=ok')) {
          send(403, {
            error: {
              code: 'step_up_required',
              message: 'Recent authentication required',
              traceId: 't',
            },
          });
        } else {
          send(200, { url: 'https://billing.stripe.com/p/session/test_1' });
        }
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
    plan = 'free';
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
  const stubStripe = (page: Page) =>
    page.route(/^https:\/\/(checkout|billing)\.stripe\.com\/.*$/, (r) =>
      r.fulfill({ status: 200, contentType: 'text/html', body: '<h1>Stripe</h1>' }),
    );

  it('shows the free plan and its limits, and upgrading goes to Stripe Checkout', async () => {
    const context = await signedIn();
    const page = await context.newPage();
    await stubStripe(page);
    await page.goto(`${webBase}/settings/billing`);
    await page.getByRole('heading', { name: 'What your plan includes' }).waitFor();
    expect(await page.getByText('Applications a day').count()).toBe(1);
    expect(await page.getByRole('button', { name: 'Manage payment and plan' }).count()).toBe(0);
    expect(await axe(page)).toEqual([]);
    await page.getByRole('button', { name: 'Upgrade to Pro' }).click();
    await page.waitForURL('https://checkout.stripe.com/**');
    expect(calls).toContain('POST /v1/billing/checkout');
    await context.close();
  });

  it('the paid plan shows its renewal date, and the portal asks for step-up then opens', async () => {
    plan = 'pro';
    const context = await signedIn();
    const page = await context.newPage();
    await stubStripe(page);
    await page.goto(`${webBase}/settings/billing`);
    await page.getByText(/Your plan renews on/).waitFor();
    expect(await page.getByRole('button', { name: 'Upgrade to Pro' }).count()).toBe(0);
    await page.getByRole('button', { name: 'Manage payment and plan' }).click();
    await page.getByRole('heading', { name: 'Confirm it is you' }).waitFor();
    expect(await axe(page)).toEqual([]);
    await page.getByRole('button', { name: 'Send me a code' }).click();
    await page.getByLabel(/Code from your authenticator app/).fill('123456');
    await page.getByRole('button', { name: /Confirm and open the billing portal/ }).click();
    await page.waitForURL('https://billing.stripe.com/**');
    await context.close();
  });
});
