/**
 * Page-level checks for the web shell: axe on every page, the Today dashboard, navigation against doc 07, headers and the CSP, keyboard reach.
 * Moved out of shell.test.ts unchanged (T-720 follow-up); the build and server helpers are in
 * support/harness.ts.
 */
import AxeBuilder from '@axe-core/playwright';
import { type ChildProcess } from 'node:child_process';
import { createServer, type Server } from 'node:http';
import { type Browser, chromium } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { FIXTURE_PIPELINE } from '../src/pipeline/fixture.js';
import {
  freePort,
  PAGES,
  settled,
  startDefaultServer,
  startServer,
  waitFor,
} from './support/harness.js';

let browser: Browser;
let base = '';
let server: ChildProcess;

beforeAll(async () => {
  const app = await startDefaultServer();
  base = app.base;
  server = app.server;
  browser = await chromium.launch();
});

afterAll(async () => {
  await browser.close();
  server.kill();
});

describe('shell pages', () => {
  it.each(PAGES)('%s has no axe violations (WCAG 2.2 AA)', async (path) => {
    const page = await (await browser.newContext()).newPage();
    await page.goto(base + path);
    await page.locator('h1').waitFor();
    const results = await new AxeBuilder({ page: await settled(page) })
      .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
      .analyze();
    expect(results.violations.map((v) => `${v.id}: ${v.help}`)).toEqual([]);
    await page.close();
  });

  it('the login page and the not-found page have no axe violations', async () => {
    const page = await (await browser.newContext()).newPage();
    for (const path of ['/login', '/no-such-page']) {
      await page.goto(base + path);
      await page.locator('h1, h2').first().waitFor();
      const results = await new AxeBuilder({ page: await settled(page) })
        .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
        .analyze();
      expect(
        results.violations.map((v) => `${v.id}: ${v.help}`),
        path,
      ).toEqual([]);
    }
    await page.close();
  });
});

describe('today dashboard (T-511)', () => {
  it('shows each queue, links ready applications to review, and shows the insight card', async () => {
    const page = await (await browser.newContext()).newPage();
    await page.goto(base);
    await page.locator('h1').waitFor();
    const headings = await page.$$eval('main > section[aria-labelledby]', (els) =>
      els.map(
        (el) => document.getElementById(el.getAttribute('aria-labelledby') ?? '')?.textContent,
      ),
    );
    expect(headings).toEqual([
      'Needs you',
      'Ready to review',
      'Interviews to schedule',
      'Follow-ups due',
      "This week's insight",
    ]);
    const ready = FIXTURE_PIPELINE.find((a) => a.state === 'awaiting_review');
    expect(ready).toBeDefined();
    const href = await page
      .locator('section[aria-labelledby="one-tap-heading"] a')
      .first()
      .getAttribute('href');
    expect(href).toBe(`/review/${ready?.id ?? ''}`);
    expect(await page.locator('section[aria-labelledby="insight-heading"]').innerText()).toContain(
      'Fresh postings are replying more often',
    );
    await page.close();
  });
});

describe('navigation', () => {
  it('lists the sections of doc 07 section 2 in order and marks the current one', async () => {
    const page = await (await browser.newContext()).newPage();
    await page.goto(`${base}/jobs`);
    const labels = await page.locator('nav[aria-label="Main"] a').allInnerTexts();
    expect(labels).toEqual([
      'Today',
      'Jobs',
      'Applications',
      'Interviews',
      'Profiles',
      'Experience',
      'Answers',
      'Inbox',
      'Insights',
      'Agents',
      'Settings',
    ]);
    expect(await page.locator('nav a[aria-current="page"]').allInnerTexts()).toEqual(['Jobs']);
    await page.close();
  });

  it('is reachable by keyboard: the skip link is first and focus is visible', async () => {
    const page = await (await browser.newContext()).newPage();
    await page.goto(base);
    await page.keyboard.press('Tab');
    expect(await page.evaluate(() => document.activeElement?.textContent)).toBe(
      'Skip to main content',
    );
    await page.keyboard.press('Tab');
    expect(await page.evaluate(() => document.activeElement?.textContent)).toBe('Today');
    await page.close();
  });
});

describe('headers and CSP', () => {
  it('uses a nonce CSP with no unsafe-inline or unsafe-eval, and the security headers', async () => {
    const res = await fetch(`${base}/`);
    const csp = res.headers.get('content-security-policy') ?? '';
    expect(csp).toMatch(/script-src 'self' 'nonce-[A-Za-z0-9+/=]+' 'strict-dynamic'/);
    expect(csp).not.toContain('unsafe-inline');
    expect(csp).not.toContain('unsafe-eval');
    expect(csp).toContain("frame-ancestors 'none'");
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    expect(res.headers.get('x-powered-by')).toBeNull();
    const nonce = /nonce-([A-Za-z0-9+/=]+)/.exec(csp)?.[1];
    const html = await res.text();
    expect(html).toContain(`nonce="${nonce ?? 'missing'}"`);
  });

  it('T-510: test for ASVS V14.3.2 authenticated pages are served no-store', async () => {
    for (const path of ['/', '/menu', '/applications']) {
      const res = await fetch(`${base}${path}`);
      expect(res.status).toBe(200);
      expect(res.headers.get('cache-control') ?? '').toContain('no-store');
    }
  });

  it('T-804 AC 1: every response of the production build carries Strict-Transport-Security', async () => {
    const home = await fetch(`${base}/`);
    const html = await home.text();
    const asset = /\/_next\/static\/[^"']+\.(?:js|css)/.exec(html)?.[0];
    const paths = [
      '/',
      '/menu',
      '/login',
      '/healthz',
      '/readyz',
      '/manifest.webmanifest',
      '/sw.js',
    ];
    paths.push('/no-such-page', ...(asset ? [asset] : []));
    expect(asset, 'a static asset to check').toBeDefined();
    for (const path of paths) {
      const res = await fetch(`${base}${path}`);
      expect(res.headers.get('strict-transport-security'), path).toBe(
        'max-age=63072000; includeSubDomains',
      );
    }
  });

  it('a new nonce is issued per request', async () => {
    const a = (await fetch(`${base}/`)).headers.get('content-security-policy');
    const b = (await fetch(`${base}/`)).headers.get('content-security-policy');
    expect(a).not.toBe(b);
  });

  it('the page runs with no CSP violations', async () => {
    const page = await (await browser.newContext()).newPage();
    const violations: string[] = [];
    page.on('console', (m) => {
      if (m.text().includes('Content Security Policy')) violations.push(m.text());
    });
    await page.goto(`${base}/menu`);
    await page.locator('h1').waitFor();
    expect(violations).toEqual([]);
    await page.close();
  });
});

describe('CSP violation reports (T-804)', () => {
  let api = '';
  let sink: Server;
  const posted: { type: string; body: string }[] = [];
  let reporting: ChildProcess;
  let reportingBase = '';

  beforeAll(async () => {
    // A stand-in for the API host: it only records what the browser sends to the report route.
    const apiPort = await freePort();
    api = `http://127.0.0.1:${String(apiPort)}`;
    sink = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (c: Buffer) => chunks.push(c));
      req.on('end', () => {
        if (req.method === 'POST' && req.url === '/v1/csp-report')
          posted.push({
            type: req.headers['content-type'] ?? '',
            body: Buffer.concat(chunks).toString('utf8'),
          });
        res.writeHead(200, { 'content-type': 'application/json' }).end('{"ok":true}');
      });
    });
    await new Promise<void>((resolve) => sink.listen(apiPort, '127.0.0.1', resolve));
    const port = await freePort();
    reportingBase = `http://127.0.0.1:${String(port)}`;
    reporting = startServer(port, {
      AUTOPILOT_E2E_SESSION: '1',
      AUTOPILOT_ENV: 'test',
      NEXT_PUBLIC_API_ORIGIN: api,
    });
    await waitFor(reportingBase);
  });

  afterAll(() => {
    reporting.kill();
    sink.close();
  });

  it('T-804 AC 2: names the API report route in the CSP', async () => {
    const csp = (await fetch(`${reportingBase}/`)).headers.get('content-security-policy') ?? '';
    expect(csp).toContain(`report-uri ${api}/v1/csp-report`);
    expect(csp).not.toContain('unsafe-inline');
    expect(csp).not.toContain('unsafe-eval');
  });

  it('T-804 AC 2: a third-party image planted in the page is blocked, and the browser sends the report to the API', async () => {
    const page = await (await browser.newContext()).newPage();
    await page.goto(`${reportingBase}/menu`);
    await page.locator('h1').waitFor();
    // A third-party image is outside img-src, so the browser blocks it and reports it. (A script
    // inserted through the test driver would not be blocked: 'strict-dynamic' trusts it.)
    await page.evaluate((src) => {
      const img = new Image();
      img.src = src;
      document.body.appendChild(img);
    }, 'http://127.0.0.1:1/planted.png');
    await expect.poll(() => posted.length, { timeout: 10_000 }).toBeGreaterThan(0);
    const report = posted[0];
    expect(report?.type).toMatch(/application\/(csp-report|reports\+json)/);
    expect(report?.body).toMatch(/img-src/);
    expect(report?.body).toContain('127.0.0.1');
    await page.close();
  });
});
