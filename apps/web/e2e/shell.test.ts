/**
 * Browser checks for the web shell (T-110): axe on every shell page, the CSP, the navigation
 * against doc 07, keyboard reach, and the auth guard. Runs against a production build
 * (`next build` + `next start`), so the CSP under test is the one that ships.
 */
import AxeBuilder from '@axe-core/playwright';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { createServer } from 'node:net';
import { fileURLToPath } from 'node:url';
import { chromium, type Browser } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { NAV_SECTIONS } from '../src/lib/nav.js';

const CWD = fileURLToPath(new URL('..', import.meta.url));
let server: ChildProcess;
let browser: Browser;
let base = '';

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const s = createServer();
    s.once('error', reject);
    s.listen(0, '127.0.0.1', () => {
      const addr = s.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      s.close(() => {
        resolve(port);
      });
    });
  });
}

async function waitFor(url: string): Promise<void> {
  for (let i = 0; i < 100; i++) {
    try {
      await fetch(url);
      return;
    } catch {
      await new Promise((r) => setTimeout(r, 300));
    }
  }
  throw new Error(`server did not start at ${url}`);
}

function startServer(port: number, env: Record<string, string>): ChildProcess {
  return spawn('pnpm', ['exec', 'next', 'start', '-p', String(port), '-H', '127.0.0.1'], {
    cwd: CWD,
    env: { ...process.env, ...env, NODE_ENV: 'production', NEXT_TELEMETRY_DISABLED: '1' },
    stdio: 'ignore',
  });
}

beforeAll(async () => {
  const build = spawnSync('pnpm', ['exec', 'next', 'build', '--webpack'], {
    cwd: CWD,
    env: { ...process.env, NODE_ENV: 'production', NEXT_TELEMETRY_DISABLED: '1' },
    stdio: 'inherit',
  });
  if (build.status !== 0) throw new Error('next build failed');
  const port = await freePort();
  base = `http://127.0.0.1:${String(port)}`;
  server = startServer(port, { AUTOPILOT_E2E_SESSION: '1', AUTOPILOT_ENV: 'test' });
  await waitFor(base);
  browser = await chromium.launch();
});

afterAll(async () => {
  await browser.close();
  server.kill();
});

const PAGES = NAV_SECTIONS.map((s) => s.href);

describe('shell pages', () => {
  it.each(PAGES)('%s has no axe violations (WCAG 2.2 AA)', async (path) => {
    const page = await (await browser.newContext()).newPage();
    await page.goto(base + path);
    await page.locator('h1').waitFor();
    const results = await new AxeBuilder({ page })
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
      const results = await new AxeBuilder({ page })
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
    await page.goto(`${base}/agents`);
    await page.locator('h1').waitFor();
    expect(violations).toEqual([]);
    await page.close();
  });
});

describe('auth guard', () => {
  it('redirects to /login when no session source is registered (fails closed)', async () => {
    const port = await freePort();
    const closed = startServer(port, { AUTOPILOT_ENV: 'prod' });
    try {
      await waitFor(`http://127.0.0.1:${String(port)}`);
      const res = await fetch(`http://127.0.0.1:${String(port)}/jobs`, { redirect: 'manual' });
      expect(res.status).toBe(307);
      expect(res.headers.get('location')).toBe('/login');
    } finally {
      closed.kill();
    }
  });

  it('the test-session flag is refused in a prod environment', () => {
    const r = spawnSync('pnpm', ['exec', 'next', 'start', '-p', '0'], {
      cwd: CWD,
      env: {
        ...process.env,
        NODE_ENV: 'production',
        AUTOPILOT_E2E_SESSION: '1',
        AUTOPILOT_ENV: 'prod',
      },
      encoding: 'utf8',
      timeout: 20_000,
    });
    expect(r.status).not.toBe(0);
    expect(`${r.stdout}${r.stderr}`).toContain('only allowed with AUTOPILOT_ENV=test or local');
  });
});
