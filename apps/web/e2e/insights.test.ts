/**
 * Insights (T-724).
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

describe('insights (T-724)', () => {
  const USER = '0190f000-0000-7000-8000-0000000000c1';
  const NEW_ID = '0190f000-0000-7000-8000-0000000000c2';
  const OLD_ID = '0190f000-0000-7000-8000-0000000000c3';
  let api: Server;
  let web: ChildProcess;
  let webBase = '';
  let status = new Map<string, string>();
  let resolved = 55;
  let empty = false;
  const calls: string[] = [];

  const group = (label: string, n: number, k: number) => ({
    label,
    n,
    k,
    mean: 0.5,
    lo: 0.25,
    hi: 0.75,
  });
  const item = (id: string, st: string) => ({
    id,
    ruleKey: 'cover_letter',
    status: st,
    narrative: null,
    action: { kind: 'attach_cover_letter' },
    better: group('with a cover letter', 30, 15),
    worse: group('without a cover letter', 25, 5),
    confidence: 0.95,
    createdAt: '2026-12-20T00:00:00.000Z',
  });

  beforeAll(async () => {
    api = createHttpServer((req, res) => {
      res.setHeader('content-type', 'application/json');
      const url = req.url ?? '';
      const send = (code: number, v: unknown) => {
        res.statusCode = code;
        res.end(JSON.stringify(v));
      };
      calls.push(`${req.method ?? ''} ${url}`);
      const m = /^\/v1\/insights\/([0-9a-f-]{36})\/(accept|dismiss)$/.exec(url);
      if (url === '/v1/auth/me') {
        send(200, {
          userId: USER,
          audience: 'web',
          stepUpFresh: false,
          aiAllowed: false,
          aiConsent: { ask: false, answer: 'declined', version: 1 },
          linkPending: false,
        });
      } else if (url === '/v1/insights' && req.method === 'GET') {
        send(200, {
          minSample: 20,
          totals: { submitted: 60, resolved, positive: 20, pending: 5 },
          items: empty
            ? []
            : [
                item(NEW_ID, status.get(NEW_ID) ?? 'new'),
                item(OLD_ID, status.get(OLD_ID) ?? 'applied'),
              ],
        });
      } else if (m !== null && req.method === 'POST') {
        const id = m[1] ?? '';
        const next = m[2] === 'accept' ? 'applied' : 'dismissed';
        status.set(id, next);
        send(200, { id, status: next });
      } else if (url.startsWith('/v1/needs-you')) {
        send(200, { items: [], nextCursor: null });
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
    status = new Map();
    resolved = 55;
    empty = false;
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

  it('shows each suggestion with its evidence and sample sizes', async () => {
    const context = await signedIn();
    const page = await context.newPage();
    await page.goto(`${webBase}/insights`);
    await page.getByRole('heading', { name: 'Suggestions' }).waitFor();
    expect(await page.getByText(/with a cover letter: 50% replied/).count()).toBe(2);
    expect(await page.getByText(/30 applications/).count()).toBe(2);
    expect(await page.getByText(/25 applications/).count()).toBe(2);
    expect(await page.getByText('Taken').count()).toBe(1);
    expect(await axe(page)).toEqual([]);
    await context.close();
  });

  it('accepts or dismisses only an open suggestion, and nothing runs without a click', async () => {
    const context = await signedIn();
    const page = await context.newPage();
    await page.goto(`${webBase}/insights`);
    await page.getByRole('heading', { name: 'Suggestions' }).waitFor();
    expect(calls.some((c) => c.startsWith('POST /v1/insights/'))).toBe(false);
    expect(await page.getByRole('button', { name: 'I will do this' }).count()).toBe(1);
    await page.getByRole('button', { name: 'Dismiss' }).click();
    await page.getByText(/Dismissed\. It will not come back/).waitFor();
    expect(calls).toContain(`POST /v1/insights/${NEW_ID}/dismiss`);
    expect(await page.getByRole('button', { name: 'I will do this' }).count()).toBe(0);
    await context.close();
  });

  it('explains how far along the user is when nothing meets the minimum', async () => {
    empty = true;
    resolved = 8;
    const context = await signedIn();
    const page = await context.newPage();
    await page.goto(`${webBase}/insights`);
    await page.getByText('Nothing to suggest yet').waitFor();
    await page.getByText(/8 of your 60 submitted applications have an outcome/).waitFor();
    expect(await axe(page)).toEqual([]);
    await page.goto(webBase);
    await page.getByText(/8 of the\s+20 we need/).waitFor();
    await context.close();
  });

  it('renders the Today insight card from the API', async () => {
    const context = await signedIn();
    const page = await context.newPage();
    await page.goto(webBase);
    const card = page.locator('section[aria-labelledby="insight-heading"]');
    await card.getByText('Applications with a cover letter are getting more replies').waitFor();
    expect(await card.getByRole('link', { name: 'See details and decide' }).count()).toBe(1);
    await context.close();
  });
});
