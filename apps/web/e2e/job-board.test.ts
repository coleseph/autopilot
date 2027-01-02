/**
 * The job board (T-962): the four tabs, search before a profile is finished, the job page with Apply,
 * Save and Hide, and axe at phone width (AC 6); a result of an unconfirmed board shows no company
 * name (AC 7, T-894).
 */
import AxeBuilder from '@axe-core/playwright';
import { type ChildProcess } from 'node:child_process';
import { createServer as createHttpServer, type Server } from 'node:http';
import { type Browser, chromium, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { freePort, settled, startServer, waitFor } from './support/harness.js';

const id = (n: number) => `0190f000-0000-7000-8000-0000000000${String(n).padStart(2, '0')}`;
const KNOWN = id(10);
const UNCONFIRMED = id(11);

const role = (roleId: string, title: string, company: { id: string; name: string } | null) => ({
  roleId,
  title,
  company,
  locations: ['Austin, TX'],
  remoteType: 'hybrid',
  pay: {
    min: 120_000,
    max: 140_000,
    currency: 'USD',
    period: 'year',
    source: 'ats',
    original: null,
  },
  seniority: null,
  firstListedAt: '2026-12-30T00:00:00.000Z',
  sponsorship: 'unknown',
  postings: [
    {
      tier: 'company_site',
      sourceName: 'Acme careers',
      url: 'https://jobs.example.test/1',
      lastSeenAt: '2026-12-31T00:00:00.000Z',
    },
  ],
});

let browser: Browser;
beforeAll(async () => {
  browser = await chromium.launch();
});
afterAll(async () => {
  await browser.close();
});

describe('job board (T-962)', () => {
  let api: Server;
  let web: ChildProcess;
  let webBase = '';

  beforeAll(async () => {
    const results = [
      role(KNOWN, 'Data engineer', { id: id(20), name: 'Acme' }),
      role(UNCONFIRMED, 'Data analyst', null),
    ];
    api = createHttpServer((req, res) => {
      res.setHeader('content-type', 'application/json');
      const url = new URL(req.url ?? '', 'http://api');
      const send = (status: number, v: unknown) => {
        res.statusCode = status;
        res.end(JSON.stringify(v));
      };
      req.on('data', () => undefined);
      req.on('end', () => {
        const one = /^\/v1\/roles\/([^/]+)$/u.exec(url.pathname);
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
          send(200, { items: [] });
        } else if (url.pathname === '/v1/jobs/search') {
          send(200, { results, next: null });
        } else if (url.pathname.startsWith('/v1/roles/marked/')) {
          send(200, { roleIds: [] });
        } else if (one?.[1] !== undefined && one[1] !== 'marked') {
          const found = results.find((r) => r.roleId === one[1]) ?? null;
          send(200, {
            roleId: one[1],
            resolvedRoleId: one[1],
            open: found !== null,
            role: found,
          });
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

  it('T-962 AC 6: All jobs and the job page work at 390px and pass axe', async () => {
    const page = await open('/jobs?view=all');
    await page.getByRole('heading', { name: 'Data engineer at Acme' }).waitFor();
    for (const tab of ['For you', 'All jobs', 'Saved', 'Hidden'])
      await page.getByRole('link', { name: tab, exact: true }).waitFor();
    expect(await axe(page)).toEqual([]);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      390,
    );
    await page.goto(`${webBase}/jobs/role/${KNOWN}`);
    await page.getByRole('heading', { name: /Data engineer/u }).waitFor();
    await page.getByRole('button', { name: 'Save', exact: true }).waitFor();
    expect(await axe(page)).toEqual([]);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      390,
    );
    await page.context().close();
  });

  it('T-962 AC 7: a result of an unconfirmed board carries no company name', async () => {
    const page = await open('/jobs?view=all');
    await page.getByRole('heading', { name: 'Data analyst' }).waitFor();
    const text = await page.locator('main').innerText();
    expect(text).not.toContain('Data analyst at');
    await page.goto(`${webBase}/jobs/role/${UNCONFIRMED}`);
    await page.getByRole('heading', { name: /Data analyst/u }).waitFor();
    expect(await page.locator('main').innerText()).not.toContain('Data analyst at');
    await page.context().close();
  });
});
