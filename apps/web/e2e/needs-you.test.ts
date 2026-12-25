/**
 * The needs-you queue on Today (T-410).
 * Moved out of shell.test.ts unchanged (T-720 follow-up); the build and server helpers are in
 * support/harness.ts.
 */
import AxeBuilder from '@axe-core/playwright';
import { type ChildProcess } from 'node:child_process';
import { createServer as createHttpServer, type Server } from 'node:http';
import { type Browser, chromium } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { freePort, settled, startServer, waitFor } from './support/harness.js';

let browser: Browser;

beforeAll(async () => {
  browser = await chromium.launch();
});

afterAll(async () => {
  await browser.close();
});

describe('needs-you queue on Today (T-410)', () => {
  const USER = '0190f000-0000-7000-8000-00000000000a';
  const ITEM = '0190f000-0000-7000-8000-00000000000b';
  const APP = '0190f000-0000-7000-8000-00000000000c';
  const FACT = '0190f000-0000-7000-8000-00000000000d';
  const SELF_ID_ITEM = '0190f000-0000-7000-8000-00000000000e';
  let api: Server;
  let web: ChildProcess;
  let webBase = '';
  let open = true;
  const resolved: { body: unknown; csrf: string | undefined }[] = [];

  beforeAll(async () => {
    api = createHttpServer((req, res) => {
      res.setHeader('content-type', 'application/json');
      const url = req.url ?? '';
      if (url === '/v1/auth/me') {
        res.end(
          JSON.stringify({
            userId: USER,
            audience: 'web',
            stepUpFresh: false,
            aiAllowed: false,
            aiConsent: { ask: false, answer: 'declined', version: 1 },
            linkPending: false,
            displayName: 'Ada',
          }),
        );
      } else if (url === '/v1/needs-you?limit=50' && req.method === 'GET') {
        const item = {
          id: ITEM,
          applicationId: APP,
          kind: 'field',
          reason: 'compose_failed',
          questionText: 'What is your notice period?',
          options: [],
          intentKey: 'notice_period',
          suggestion: {
            text: 'Two weeks.',
            facts: [{ id: FACT, text: 'Gave two weeks notice at Example Payments' }],
          },
          job: { title: 'Backend Engineer', company: 'Example Payments' },
          canSave: true,
          sensitive: false,
          createdAt: '2026-12-19T00:00:00.000Z',
        };
        const selfId = {
          ...item,
          id: SELF_ID_ITEM,
          reason: 'option_unmapped',
          questionText: 'Gender',
          intentKey: 'eeo_gender',
          suggestion: null,
          canSave: false,
          sensitive: true,
        };
        // The listing after an answer comes back late, as it can on a loaded runner: the page
        // must wait for the refreshed queue, not read it as soon as the thanks line shows.
        if (open) res.end(JSON.stringify({ items: [item, selfId] }));
        else setTimeout(() => res.end(JSON.stringify({ items: [] })), 750);
      } else if (url === `/v1/needs-you/${ITEM}/resolve` && req.method === 'POST') {
        let raw = '';
        req.on('data', (c: Buffer) => (raw += c.toString()));
        req.on('end', () => {
          const csrf = req.headers['x-csrf-token'];
          resolved.push({
            body: JSON.parse(raw) as unknown,
            csrf: typeof csrf === 'string' ? csrf : undefined,
          });
          open = false;
          res.end(
            JSON.stringify({
              itemId: ITEM,
              applicationId: APP,
              resolution: 'answered_saved',
              outcome: 'resumed',
            }),
          );
        });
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

  it('shows the item with its reason, the job and the facts behind the suggestion, with no axe violations', async () => {
    const context = await browser.newContext({
      extraHTTPHeaders: { cookie: '__Host-ap_session=good; __Host-ap_csrf=tok' },
    });
    const page = await context.newPage();
    await page.goto(webBase);
    // The shell shows the signed-in first name from /v1/auth/me.
    await page.getByRole('button', { name: /Ada/ }).first().waitFor();
    expect(await page.getByRole('button', { name: /Your account/ }).count()).toBe(0);
    await page
      .getByRole('heading', { name: 'Backend Engineer at Example Payments' })
      .first()
      .waitFor();
    expect(await page.getByText('Our draft did not pass the check').count()).toBe(1);
    await page.getByText('Suggested answer, from your experience').click();
    expect(await page.getByText('Gave two weeks notice at Example Payments').isVisible()).toBe(
      true,
    );
    expect(await page.getByLabel('Your answer').inputValue()).toBe('Two weeks.');
    // A self-ID question has no text box: it points to the encrypted self-ID screen.
    expect(await page.getByRole('link', { name: 'self-ID screen' }).getAttribute('href')).toBe(
      '/answers',
    );
    expect(await page.getByRole('textbox').count()).toBe(1);
    const results = await new AxeBuilder({ page: await settled(page) })
      .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
      .analyze();
    expect(results.violations.map((v) => `${v.id}: ${v.help}`)).toEqual([]);
    await context.close();
  });

  it('answering sends the answer and the save choice, then the queue is clear', async () => {
    const context = await browser.newContext({
      extraHTTPHeaders: { cookie: '__Host-ap_session=good; __Host-ap_csrf=tok' },
    });
    const page = await context.newPage();
    await page.goto(webBase);
    // The prefilled draft hydrates after first paint, and hydration can reset or append to what
    // was typed. Wait until React owns the textarea (it attaches a fiber key on hydrate), then
    // fill and check that the value stuck before going on.
    await page.waitForFunction(() => {
      const el = document.querySelector<HTMLTextAreaElement>('textarea[name="text"]');
      return (
        el?.value === 'Two weeks.' && Object.keys(el).some((k) => k.startsWith('__reactFiber'))
      );
    });
    const answer = page.getByLabel('Your answer');
    await answer.fill('One month');
    await expect.poll(() => answer.inputValue()).toBe('One month');
    await page.getByLabel(/Save to my answers/).check();
    await page.getByRole('button', { name: 'Use this answer' }).click();
    const thanks = page.getByRole('status').filter({ hasText: 'Thanks.' }).first();
    await thanks.waitFor();
    expect(await thanks.innerText()).toContain('Thanks. The application is moving again.');
    expect(resolved).toEqual([
      { body: { action: 'answer', text: 'One month', save: true }, csrf: 'tok' },
    ]);
    // The thanks line comes from the action's result; the emptied queue comes from the refreshed
    // listing, which can land later. Wait for it rather than reading the page once.
    await expect
      .poll(() => page.getByText('Nothing needs you right now').count(), { timeout: 10_000 })
      .toBe(1);
    await context.close();
  });
});
