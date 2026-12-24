/**
 * Manual-lane copy sheet (T-732 part 2).
 * Moved out of shell.test.ts unchanged (T-720 follow-up); the build and server helpers are in
 * support/harness.ts.
 */
import AxeBuilder from '@axe-core/playwright';
import { type ChildProcess } from 'node:child_process';
import { createServer as createHttpServer, type Server } from 'node:http';
import { type Browser, chromium, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { horizontalOverflow, PHONE_CONTEXT, tapTargetViolations } from './phone-checks.js';
import { freePort, settled, startServer, waitFor } from './support/harness.js';

let browser: Browser;

beforeAll(async () => {
  browser = await chromium.launch();
});

afterAll(async () => {
  await browser.close();
});

describe('Manual-lane copy sheet (T-732 part 2)', () => {
  const USER = '0190f000-0000-7000-8000-0000000000c1';
  const APP = '0190f000-0000-7000-8000-0000000000c2';
  const OTHER = '0190f000-0000-7000-8000-0000000000c3';
  const F_EMAIL = '0190f000-0000-7000-8000-0000000000d1';
  const F_VET = '0190f000-0000-7000-8000-0000000000d2';
  const F_NEW = '0190f000-0000-7000-8000-0000000000d3';
  const SECRET = 'VETERAN-SECRET-VALUE';
  const AXE_TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'];
  let api: Server;
  let web: ChildProcess;
  let webBase = '';
  let steppedUp = false;
  const reveals: string[] = [];

  beforeAll(async () => {
    api = createHttpServer((req, res) => {
      res.setHeader('content-type', 'application/json');
      const url = req.url ?? '';
      req.resume();
      req.on('end', () => {
        const json = (status: number, v: unknown) => {
          res.statusCode = status;
          res.end(JSON.stringify(v));
        };
        if (url === '/v1/auth/me') {
          json(200, {
            userId: USER,
            audience: 'web',
            stepUpFresh: false,
            aiAllowed: false,
            aiConsent: { ask: false, answer: 'declined', version: 1 },
            linkPending: false,
          });
        } else if (url === `/v1/applications/${APP}/copy-sheet`) {
          json(200, {
            applicationId: APP,
            title: 'Backend Engineer',
            company: 'Example Co',
            postingUrl: 'https://jobs.example.test/1',
            rows: [
              { kind: 'text', fieldId: F_EMAIL, label: 'Email', value: 'a@example.test' },
              {
                kind: 'hidden',
                fieldId: F_VET,
                label: 'Veteran status',
                intentKey: 'veteran_status',
              },
              { kind: 'needs_you', fieldId: F_NEW, label: 'Why us?' },
            ],
          });
        } else if (url === `/v1/applications/${OTHER}/copy-sheet`) {
          json(409, { error: { code: 'conflict', message: 'not manual', traceId: 't' } });
        } else if (url === `/v1/applications/${APP}/copy-sheet/${F_VET}`) {
          if (!steppedUp) {
            json(403, { error: { code: 'step_up_required', message: 'step up', traceId: 't' } });
          } else {
            reveals.push(url);
            json(200, { fieldId: F_VET, value: SECRET });
          }
        } else if (url === '/v1/auth/step-up/challenge') {
          json(200, { challengeId: 'chal-1' });
        } else if (url === '/v1/auth/step-up/verify') {
          steppedUp = true;
          json(200, { method: 'totp' });
        } else {
          json(404, { error: { code: 'not_found', message: 'nf', traceId: 't' } });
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
  afterAll(() => {
    web.kill();
    api.close();
  });

  const phone = () =>
    browser.newContext({
      ...PHONE_CONTEXT,
      extraHTTPHeaders: { cookie: '__Host-ap_session=good; __Host-ap_csrf=tok' },
    });
  // A step-up or reveal can still be navigating when its heading is there: wait for the load
  // and a title first, or axe's document-title rule runs on a page that has none yet.
  const axe = async (page: Page) =>
    (
      await new AxeBuilder({ page: await settled(page) }).withTags(AXE_TAGS).analyze()
    ).violations.map((v) => `${v.id}: ${v.help}`);

  it('shows answers as text, the posting in a new tab, and sensitive rows hidden, at 390 px', async () => {
    const context = await phone();
    const page = await context.newPage();
    await page.goto(`${webBase}/applications/${APP}/copy`);
    await page.getByRole('heading', { name: 'Copy sheet: Backend Engineer, Example Co' }).waitFor();
    expect(await page.getByText('a@example.test').count()).toBe(1);
    expect(await page.getByRole('button', { name: 'Copy Email' }).count()).toBe(1);
    const posting = page.getByRole('link', { name: 'Open the job posting (new tab)' });
    expect(await posting.getAttribute('target')).toBe('_blank');
    expect(await posting.getAttribute('rel')).toBe('noopener noreferrer');
    expect(await page.getByRole('link', { name: 'Show Veteran status' }).count()).toBe(1);
    expect(await page.content()).not.toContain(SECRET);
    expect(reveals).toHaveLength(0);
    expect(await horizontalOverflow(page)).toBe(0);
    expect(await tapTargetViolations(page)).toEqual([]);
    expect(await axe(page)).toEqual([]);
    await context.close();
  });

  it('says plainly when the application is not one you send yourself', async () => {
    const context = await phone();
    const page = await context.newPage();
    await page.goto(`${webBase}/applications/${OTHER}/copy`);
    await page.getByText('is not one you send yourself').waitFor();
    await context.close();
  });

  it('shows a hidden answer only on a tap after step-up, never in the document, a URL or storage', async () => {
    const context = await phone();
    const page = await context.newPage();
    const urls: string[] = [];
    page.on('request', (r) => urls.push(r.url()));
    await page.goto(`${webBase}/applications/${APP}/copy`);
    await page.getByRole('link', { name: 'Show Veteran status' }).click();
    const reveal = page.getByRole('button', { name: 'Show Veteran status' });
    await reveal.waitFor();
    // Loading the page reads nothing: the value is fetched only by the tap's server action.
    expect(reveals).toHaveLength(0);
    expect(await page.content()).not.toContain(SECRET);
    await reveal.click();
    await page.getByRole('button', { name: 'Check it is me' }).click();
    await page.getByLabel('Code from your authenticator app').fill('123456');
    expect(await axe(page)).toEqual([]);
    await page.getByRole('button', { name: 'Show Veteran status' }).click();
    // Back on the page with a fresh step-up: still nothing read until the next tap.
    await page.getByText('It stays hidden until you choose to show it').waitFor();
    expect(reveals).toHaveLength(0);
    expect(await page.content()).not.toContain(SECRET);
    await page.getByRole('button', { name: 'Show Veteran status' }).click();
    await page.getByRole('button', { name: 'Clear clipboard' }).waitFor();
    expect(await page.getByLabel('Veteran status').textContent()).toBe(SECRET);
    expect(reveals).toHaveLength(1);
    expect(await axe(page)).toEqual([]);
    await page.getByRole('button', { name: 'Hide' }).click();
    await page.getByRole('button', { name: 'Show Veteran status' }).waitFor();
    expect(await page.content()).not.toContain(SECRET);
    for (const u of urls) expect(u).not.toContain(SECRET);
    const stored = await page.evaluate(() =>
      JSON.stringify([
        Object.entries(localStorage),
        Object.entries(sessionStorage),
        document.cookie,
      ]),
    );
    expect(stored).not.toContain(SECRET);
    // A reload reads nothing either.
    await page.reload();
    await page.getByRole('button', { name: 'Show Veteran status' }).waitFor();
    expect(reveals).toHaveLength(1);
    expect(await page.content()).not.toContain(SECRET);
    await context.close();
  });

  it('marks the sheet and reveal pages no-store', async () => {
    for (const path of [`/applications/${APP}/copy`, `/applications/${APP}/copy/${F_VET}`]) {
      const res = await fetch(`${webBase}${path}`, {
        headers: { cookie: '__Host-ap_session=good; __Host-ap_csrf=tok' },
      });
      expect(res.headers.get('cache-control'), path).toBe('no-store');
    }
  });
});
