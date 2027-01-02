/**
 * T-867: the landing page chat in a real browser, against a fake API that answers in the contract's
 * shapes. One message gives a count and sample jobs with no account, no dialog and no third party
 * (AC 1, AC 4); the conversation works with the keyboard, at 390px and with reduced motion, and passes
 * axe (AC 2); the same form works with scripts off (AC 3); with the switch off the visitor goes to
 * sign-in as before (AC 5). Nothing leaves this machine.
 */
import { type ChildProcess } from 'node:child_process';
import { createServer as createHttpServer, type IncomingMessage, type Server } from 'node:http';
import AxeBuilder from '@axe-core/playwright';
import { StartAnswer } from '@autopilot/contracts';
import { type Browser, type BrowserContext, type Page, chromium } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { freePort, settled, startServer, waitFor } from './support/harness.js';

const COOKIE = '__Host-ap_start=tok1; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=3600';
const ROLE = '018f0000-0000-7000-8000-0000000000a1';
const TITLE = '018f0000-0000-7000-8000-0000000000aa';

const base = StartAnswer.parse({
  state: { v: 1, facts: {}, asked: [], skipped: [], declined: [] },
  count: { is: 'not_counted' },
  jobs: { is: 'not_counted' },
  rulesOnly: true,
  choice: null,
  lines: [],
  next: null,
  panel: [],
  payCheck: null,
});

const counted = StartAnswer.parse({
  ...base,
  state: {
    v: 1,
    facts: {
      titles: { value: [TITLE], origin: 'said', confirmed: true },
      where: {
        value: { modes: ['remote'], places: [], states: [] },
        origin: 'said',
        confirmed: true,
      },
    },
    asked: [],
    skipped: [],
    declined: [],
  },
  count: { is: 'ok', fits: 412, depends: 38 },
  jobs: {
    is: 'ok',
    jobs: [
      {
        id: ROLE,
        title: 'Backend engineer',
        company: 'Acme Robotics',
        place: 'Austin, TX',
        pay: { min: 140_000, max: 170_000, period: 'year' },
        postedAt: new Date(Date.now() - 2 * 86_400_000).toISOString(),
      },
    ],
  },
  lines: [{ id: 'count', text: 'I found 412 jobs that fit. 38 more depend on an answer.' }],
  panel: [
    { fact: 'titles', label: 'Work', text: 'Backend engineer' },
    { fact: 'where', label: 'Where', text: 'Remote' },
  ],
});

describe('the landing page chat in a browser (T-867)', () => {
  let browser: Browser;
  let api: Server;
  let web: ChildProcess;
  let webBase = '';
  let flagOn = true;
  const calls: string[] = [];

  beforeAll(async () => {
    browser = await chromium.launch({
      proxy: { server: 'http://127.0.0.1:1', bypass: '127.0.0.1' },
    });
    api = createHttpServer((req: IncomingMessage, res) => {
      calls.push(`${req.method ?? ''} ${req.url ?? ''}`);
      res.setHeader('content-type', 'application/json');
      if (!flagOn) {
        res.statusCode = 404;
        res.end('{"error":{"code":"not_found"}}');
        return;
      }
      if (req.method === 'GET') return void res.end(JSON.stringify(base));
      res.setHeader('set-cookie', COOKIE);
      res.end(JSON.stringify(req.method === 'DELETE' ? base : counted));
    });
    await new Promise<void>((r) => api.listen(0, '127.0.0.1', r));
    const apiOrigin = `http://127.0.0.1:${String((api.address() as { port: number }).port)}`;
    const port = await freePort();
    webBase = `http://127.0.0.1:${String(port)}`;
    web = startServer(port, { API_INTERNAL_ORIGIN: apiOrigin, AUTOPILOT_ENV: 'test' });
    await waitFor(webBase);
  });
  afterAll(async () => {
    await browser.close();
    web.kill();
    api.close();
  });

  const visitor = (opts: { javaScriptEnabled?: boolean; reducedMotion?: 'reduce' } = {}) =>
    browser.newContext({ viewport: { width: 390, height: 844 }, ...opts });

  const axe = async (page: Page) =>
    (
      await new AxeBuilder({ page: await settled(page) })
        .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
        .analyze()
    ).violations.map((v) => `${v.id}: ${v.help}`);

  const hosts = (context: BrowserContext) => {
    const seen = new Set<string>();
    context.on('request', (r) => seen.add(new URL(r.url()).host));
    return seen;
  };

  it('T-867 AC 1, T-867 AC 4: one message gives a count and a job, with no account and no other site', async () => {
    const context = await visitor();
    const seen = hosts(context);
    const page = await context.newPage();
    await page.goto(`${webBase}/`);
    await page.getByRole('heading', { name: 'What jobs are you looking for?' }).waitFor();
    expect(await page.getByRole('dialog').count()).toBe(0);
    expect(await page.locator('input[type=email], input[type=password]').count()).toBe(0);
    await page.getByLabel('What jobs are you looking for?').fill('backend engineer, remote');
    await page.getByRole('button', { name: 'Send', exact: true }).first().click();
    await page.getByText('I found 412 jobs that fit.').waitFor();
    expect(await page.getByText('412').count()).toBeGreaterThan(0);
    await page.getByText('Acme Robotics').waitFor();
    expect(page.url()).toBe(`${webBase}/`);
    expect([...seen]).toEqual([new URL(webBase).host]);
    await context.close();
  });

  it('T-867 AC 2: a keyboard gets the whole conversation, each reply is announced once, axe is clean', async () => {
    const context = await visitor({ reducedMotion: 'reduce' });
    const page = await context.newPage();
    await page.goto(`${webBase}/`);
    expect(await axe(page)).toEqual([]);
    await page.getByLabel('What jobs are you looking for?').focus();
    await page.keyboard.type('backend engineer, remote');
    await page.keyboard.press('Tab');
    expect(await page.evaluate(() => document.activeElement?.textContent)).toBe('Send');
    await page.keyboard.press('Enter');
    await page.getByText('I found 412 jobs that fit.').waitFor();
    // One live region holds the conversation, and the reply is in it once.
    // (Next's own route announcer is the only other one, and it is empty.)
    const live = await page
      .locator('[aria-live]:not(#__next-route-announcer__)')
      .evaluateAll((els) => els.map((e) => e.id));
    expect(live).toEqual(['latest']);
    expect(await page.locator('[role=log]').getByText('I found 412 jobs that fit.').count()).toBe(
      1,
    );
    // Nothing is wider than a phone.
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      390,
    );
    expect(await axe(page)).toEqual([]);
    await context.close();
  });

  it('T-867 AC 3: without scripts the form posts and shows the same count', async () => {
    const context = await visitor({ javaScriptEnabled: false });
    const page = await context.newPage();
    await page.goto(`${webBase}/`);
    await page.getByLabel('What jobs are you looking for?').fill('backend engineer, remote');
    await page.getByRole('button', { name: 'Send', exact: true }).first().click();
    await page.getByText('I found 412 jobs that fit.').waitFor();
    await page.getByText('Acme Robotics').waitFor();
    await context.close();
  });

  it('T-867 AC 5: with the switch off, a visitor goes to sign-in as before', async () => {
    flagOn = false;
    try {
      const context = await visitor();
      const page = await context.newPage();
      await page.goto(`${webBase}/`);
      await page.waitForURL(/\/login/);
      await context.close();
    } finally {
      flagOn = true;
    }
  });
});
