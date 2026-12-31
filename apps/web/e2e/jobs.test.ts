/**
 * The Jobs feed (T-852): the facts on each card, saving, skipping and bringing back, the filters
 * that live in the address, and axe at phone width.
 */
import AxeBuilder from '@axe-core/playwright';
import { type ChildProcess } from 'node:child_process';
import { createServer as createHttpServer, type Server } from 'node:http';
import { type Browser, chromium, type Page } from 'playwright';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { freePort, settled, startServer, waitFor } from './support/harness.js';

const id = (n: number) => `0190f000-0000-7000-8000-0000000000${String(n).padStart(2, '0')}`;
const PROFILE = id(1);

const base = {
  company: 'Acme',
  location: 'Austin, TX',
  workStyle: 'hybrid',
  pay: { min: 120_000, max: 140_000, currency: 'USD', period: 'year' },
  workType: null,
  url: 'https://jobs.example.test/1',
  reason: 'Strong on skills (9/10 required).',
  gap: null,
  savedAt: null,
  companyConfirmed: true,
  ageDays: 2,
};
const queueItem = (n: number, over: object) => ({
  ...base,
  matchId: id(n),
  jobId: id(n + 50),
  title: `Engineer ${String(n)}`,
  fit: 88,
  strength: { score: 70, factors: { fit: 1, materials: 1, timing: 1, warmPath: 0 } },
  lane: 'one_tap',
  laneReasons: [],
  ghostScore: null,
  ghostReasons: [],
  knockouts: [],
  formState: 'ready',
  ...over,
});

let browser: Browser;
beforeAll(async () => {
  browser = await chromium.launch();
});
afterAll(async () => {
  await browser.close();
});

describe('jobs feed (T-852)', () => {
  let api: Server;
  let web: ChildProcess;
  let webBase = '';
  const saved = new Set<string>();
  const skipped = new Set<string>();

  const items = () =>
    [
      queueItem(2, {}),
      queueItem(3, { location: null, workStyle: null, pay: null, url: null, ageDays: null }),
    ]
      .filter((i) => !skipped.has(i.matchId))
      .map((i) => ({ ...i, savedAt: saved.has(i.matchId) ? '2026-12-30T00:00:00.000Z' : null }));

  const shelfOf = (ids: ReadonlySet<string>) =>
    [...ids].map((matchId) => ({
      ...base,
      matchId,
      jobId: id(60),
      title: 'Kept engineer',
      fit: 88,
      savedAt: saved.has(matchId) ? '2026-12-30T00:00:00.000Z' : null,
      skippedAt: skipped.has(matchId) ? '2026-12-30T00:00:00.000Z' : null,
    }));

  beforeAll(async () => {
    api = createHttpServer((req, res) => {
      res.setHeader('content-type', 'application/json');
      const url = new URL(req.url ?? '', 'http://api');
      const send = (status: number, v: unknown) => {
        res.statusCode = status;
        res.end(JSON.stringify(v));
      };
      let raw = '';
      req.on('data', (c: Buffer) => (raw += c.toString()));
      req.on('end', () => {
        const action = /^\/v1\/queue\/([^/]+)\/(save|skip|unskip)$/u.exec(url.pathname);
        if (url.pathname === '/v1/auth/me') {
          send(200, {
            userId: id(99),
            audience: 'web',
            stepUpFresh: false,
            aiAllowed: false,
            aiConsent: { ask: false, answer: 'declined', version: 1 },
            linkPending: false,
          });
        } else if (url.pathname === '/v1/profiles') {
          send(200, {
            items: [
              {
                id: PROFILE,
                name: 'Main',
                isDefault: true,
                autonomy: null,
                dailyCap: null,
                weeklyCap: null,
                fitThreshold: null,
                contactEmailOverride: null,
                archivedAt: null,
                createdAt: '2026-12-01T00:00:00.000Z',
                titles: [],
                resumeVariants: [],
              },
            ],
          });
        } else if (url.pathname === `/v1/profiles/${PROFILE}/queue`) {
          send(200, { items: items(), remaining: { day: 5, week: 20 }, held: [] });
        } else if (url.pathname === `/v1/profiles/${PROFILE}/queue/shelf`) {
          send(200, {
            items: shelfOf(url.searchParams.get('kind') === 'saved' ? saved : skipped),
          });
        } else if (action?.[1] !== undefined && req.method === 'POST') {
          const [, matchId = '', verb] = action;
          if (verb === 'save') {
            const on = (JSON.parse(raw) as { saved: boolean }).saved;
            if (on) saved.add(matchId);
            else saved.delete(matchId);
            send(200, { matchId, saved: on });
          } else if (verb === 'skip') {
            skipped.add(matchId);
            send(200, { matchId, skipped: true });
          } else {
            skipped.delete(matchId);
            send(200, { matchId, restored: true });
          }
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
    saved.clear();
    skipped.clear();
  });
  afterAll(() => {
    web.kill();
    api.close();
  });

  const open = async (path: string, width = 390) => {
    const context = await browser.newContext({ viewport: { width, height: 900 } });
    await context.addCookies(
      ['__Host-ap_session', '__Host-ap_csrf'].map((name) => ({
        name,
        value: 'good',
        domain: '127.0.0.1',
        path: '/',
        secure: true,
      })),
    );
    const page = await context.newPage();
    await page.goto(`${webBase}${path}`);
    return page;
  };
  const axe = async (page: Page) =>
    (
      await new AxeBuilder({ page: await settled(page) })
        .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
        .analyze()
    ).violations.map((v) => `${v.id}: ${v.help}`);
  const card = (page: Page, title: string) =>
    page.locator('li', { has: page.getByRole('heading', { name: title }) });

  it('T-852 AC 1: every card reads place, work style, pay, work type and age in that order', async () => {
    const page = await open('/jobs');
    const terms = (title: string) => card(page, title).locator('dd').allInnerTexts();
    // allInnerTexts does not wait, and a streamed page can reveal its cards after `load`.
    await card(page, 'Engineer 2 at Acme').waitFor();
    expect(await terms('Engineer 2 at Acme')).toEqual([
      'Austin, TX',
      'Hybrid',
      'USD 120,000 to 140,000 a year',
      'Work type not given',
      'Posted 2 days ago',
    ]);
    expect((await terms('Engineer 3 at Acme'))[2]).toBe('Pay not given');
    expect(await axe(page)).toEqual([]);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      390,
    );
    await page.context().close();
  });

  it('T-852 AC 2: a skipped job comes back, and a saved job survives a refresh', async () => {
    const page = await open('/jobs');
    const first = card(page, 'Engineer 2 at Acme');
    await first.getByRole('button', { name: 'Save for later' }).click();
    await first.getByRole('button', { name: 'Remove from saved' }).waitFor();
    await page.reload();
    await first.getByRole('button', { name: 'Remove from saved' }).waitFor();
    await first.getByRole('button', { name: 'Skip', exact: true }).click();
    await first.waitFor({ state: 'detached' });
    await page.getByRole('link', { name: 'Skipped' }).click();
    await page.getByRole('button', { name: 'Bring back' }).click();
    await page.getByText('Nothing skipped lately').waitFor();
    expect(await axe(page)).toEqual([]);
    await page.context().close();
  });

  it('T-852 AC 3: filters work from the keyboard, live in the address and say what to loosen', async () => {
    const page = await open('/jobs');
    await page.getByLabel('Lowest yearly pay').selectOption('200000');
    await page.getByLabel('Place').fill('Austin');
    await page.getByLabel('Place').press('Enter');
    await page.waitForURL(/pay=200000/);
    expect(page.url()).toContain('place=Austin');
    await page.getByText('Loosen “Lowest pay” to see 1 job.').waitFor();
    expect(await axe(page)).toEqual([]);
    await page.getByRole('link', { name: 'Clear the filters' }).click();
    await page.getByRole('heading', { name: 'Engineer 3 at Acme' }).waitFor();
    await page.context().close();
  });
});
