/**
 * The keep page (T-869 D2) without JavaScript, as it has to work: what the browser said before the
 * sign-in is shown, saved or discarded, and the start cookie follows the API.
 */
import AxeBuilder from '@axe-core/playwright';
import type { GuestOffer } from '@autopilot/contracts';
import { type ChildProcess } from 'node:child_process';
import { createServer as createHttpServer, type Server } from 'node:http';
import { type Browser, type BrowserContext, chromium } from 'playwright';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { freePort, startServer, waitFor } from './support/harness.js';

const TITLE = '0190f000-0000-7000-8000-0000000000b1';
const PROFILE = '0190f000-0000-7000-8000-0000000000c1';
const OFFER: GuestOffer = {
  seen: 'mark-1',
  account: 'nurse@example.test',
  hasProfile: false,
  atProfileLimit: false,
  titles: [{ id: TITLE, name: 'Registered Nurse' }],
  level: 'senior',
  where: {
    modes: ['onsite'],
    places: [{ id: TITLE, name: 'Round Rock, TX', radiusKm: 50 }],
    states: ['Vermont'],
  },
  lowestPay: { amount: 45, period: 'hour', currency: 'USD' },
  workType: ['contract'],
  needsSponsorship: { value: false, saved: false },
  usPerson: { value: true, saved: false },
  clearance: { value: 'held', saved: false },
};
const GONE = '__Host-ap_start=; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=0';

describe('keeping what was said before signing in (T-869)', () => {
  let browser: Browser;
  let api: Server;
  let web: ChildProcess;
  let base = '';
  let offer: GuestOffer | null = OFFER;
  let refuse: string | null = null;
  let calls: string[] = [];
  let bodies: unknown[] = [];

  const answer = (route: string, raw: string): [number, unknown, string?] => {
    switch (route) {
      case 'GET /v1/auth/me':
        return [
          200,
          {
            userId: '0190f000-0000-7000-8000-0000000000a1',
            audience: 'web',
            stepUpFresh: false,
            aiAllowed: false,
            aiConsent: { ask: false, answer: 'declined', version: 1 },
            linkPending: false,
          },
        ];
      case 'GET /v1/onboarding':
        return [
          200,
          {
            steps: [
              { id: 'ai_consent', label: 'AI', skippable: false, status: 'done' },
              { id: 'resume', label: 'Upload your resume', skippable: false, status: 'current' },
            ],
            currentStep: 'resume',
            complete: false,
          },
        ];
      case 'GET /v1/guest-offer':
        return [200, { offer }];
      case 'POST /v1/guest-offer':
        bodies.push(JSON.parse(raw));
        if (refuse !== null)
          return [
            409,
            {
              error: {
                code: 'conflict',
                message: 'x',
                traceId: 't',
                details: [{ path: 'seen', code: refuse }],
              },
            },
          ];
        offer = null;
        return [200, { is: 'claimed', profileId: PROFILE }, GONE];
      case 'DELETE /v1/guest-offer':
        offer = null;
        return [200, { offer: null }, GONE];
      default:
        return [404, {}];
    }
  };

  beforeAll(async () => {
    browser = await chromium.launch();
    api = createHttpServer((req, res) => {
      let raw = '';
      req.on('data', (c: Buffer) => (raw += c.toString()));
      req.on('end', () => {
        const route = `${req.method ?? ''} ${(req.url ?? '').split('?')[0] ?? ''}`;
        calls.push(route);
        const [status, body, cookie] = answer(route, raw);
        res.writeHead(status, {
          'content-type': 'application/json',
          ...(cookie === undefined ? {} : { 'set-cookie': cookie }),
        });
        res.end(JSON.stringify(body));
      });
    });
    await new Promise<void>((r) => api.listen(0, '127.0.0.1', r));
    const port = await freePort();
    base = `http://localhost:${String(port)}`;
    web = startServer(port, {
      API_INTERNAL_ORIGIN: `http://127.0.0.1:${String((api.address() as { port: number }).port)}`,
      AUTOPILOT_ENV: 'test',
    });
    await waitFor(`http://127.0.0.1:${String(port)}`);
  });
  afterAll(async () => {
    web.kill();
    api.close();
    await browser.close();
  });
  beforeEach(() => {
    offer = OFFER;
    refuse = null;
    calls = [];
    bodies = [];
  });

  /** `localhost` is a secure origin for the browser, so it holds `__Host-` cookies as in production. */
  const visit = async (start = true, js = false): Promise<BrowserContext> => {
    const context = await browser.newContext({ javaScriptEnabled: js });
    await context.addCookies(
      [['session', 'good'], ['csrf', 'tok'], ...(start ? [['start', 'guest']] : [])].map(
        ([name = '', value = '']) => ({
          name: `__Host-ap_${name}`,
          value,
          url: base.replace('http:', 'https:'),
          secure: true,
          httpOnly: true,
          sameSite: 'Lax' as const,
        }),
      ),
    );
    return context;
  };
  const startCookie = async (c: BrowserContext) =>
    (await c.cookies(base.replace('http:', 'https:'))).some((k) => k.name === '__Host-ap_start');

  it('T-869 AC 3: shows whose account it is and every fact, and saves only what was ticked', async () => {
    const context = await visit();
    const page = await context.newPage();
    await page.goto(`${base}/keep`);
    const main = await page.locator('main').innerText();
    for (const said of [
      'nurse@example.test',
      'Registered Nurse',
      'Senior',
      'Round Rock, TX (within 31 miles)',
      '$45 an hour',
      'Contract',
    ])
      expect(main).toContain(said);
    expect(await page.locator('input:checked').count()).toBe(0);
    const buttons = ['Save these', 'Discard'].map((name) => page.getByRole('button', { name }));
    const [save, discard] = await Promise.all(buttons.map((b) => b.getAttribute('data-variant')));
    expect(save).toBe(discard);

    await page
      .getByRole('group', { name: /US citizen/ })
      .getByRole('checkbox')
      .check();
    await page.getByRole('combobox').selectOption('Secret');
    await page.getByRole('button', { name: 'Save these' }).click();
    await page.waitForURL(`${base}/onboarding?kept=saved`);
    expect(bodies).toEqual([
      { seen: 'mark-1', eligibility: { usPerson: true, clearance: 'Secret' } },
    ]);
    expect(await startCookie(context)).toBe(false);
    await context.close();
  });

  it('T-869 AC 3: discards, and a list that changed is shown again instead of saved', async () => {
    const context = await visit();
    const page = await context.newPage();
    refuse = 'offer_changed';
    await page.goto(`${base}/keep`);
    await page.getByRole('button', { name: 'Save these' }).click();
    await page.getByRole('alert').filter({ hasText: 'changed since you opened' }).waitFor();
    expect(await startCookie(context)).toBe(true);
    await page.getByRole('button', { name: 'Discard' }).click();
    await page.waitForURL(`${base}/onboarding?kept=discarded`);
    expect(calls).toContain('DELETE /v1/guest-offer');
    expect(await startCookie(context)).toBe(false);
    await context.close();
  });

  it('offers a new profile to somebody who has one, asks for a missing title, and asks nothing without the cookie', async () => {
    const context = await visit();
    const page = await context.newPage();
    offer = { ...OFFER, hasProfile: true };
    await page.goto(`${base}/keep`);
    await page.getByRole('button', { name: 'Make a new profile' }).waitFor();
    offer = { ...OFFER, titles: [] };
    await page.goto(`${base}/keep`);
    await page.getByLabel('Job title').waitFor();
    expect(await page.getByRole('button', { name: /Save|Make/ }).count()).toBe(0);
    await context.close();

    calls = [];
    const plain = await visit(false);
    const other = await plain.newPage();
    await other.goto(`${base}/onboarding`);
    expect(await other.getByRole('link', { name: 'Save it or discard it' }).count()).toBe(0);
    expect(calls).not.toContain('GET /v1/guest-offer');
    await plain.close();
  });

  it('is one click from onboarding, says what came of it, and has no accessibility violations', async () => {
    const context = await visit(true, true);
    const page = await context.newPage();
    await page.goto(`${base}/onboarding`);
    await page.getByRole('link', { name: 'Save it or discard it' }).click();
    await page.waitForURL(`${base}/keep`);
    await page.getByRole('button', { name: 'Save these' }).waitFor();
    await page.waitForFunction(() => document.title.trim().length > 0);
    const found = await new AxeBuilder({ page })
      .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
      .analyze();
    expect(found.violations.map((v) => `${v.id}: ${v.help}`)).toEqual([]);
    await page.getByRole('button', { name: 'Save these' }).click();
    await page.getByText('Saved. What you told us is in your new profile.').waitFor();
    expect(await page.getByRole('link', { name: 'Save it or discard it' }).count()).toBe(0);
    await context.close();
  });
});
