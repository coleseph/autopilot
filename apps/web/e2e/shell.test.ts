/**
 * Browser checks for the web shell (T-110): axe on every shell page, the CSP, the navigation
 * against doc 07, keyboard reach, and the auth guard. Runs against a production build
 * (`next build` + `next start`), so the CSP under test is the one that ships.
 */
import AxeBuilder from '@axe-core/playwright';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { createServer as createHttpServer, type Server } from 'node:http';
import { createServer } from 'node:net';
import { fileURLToPath } from 'node:url';
import { chromium, type Browser, type Page } from 'playwright';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { APPLICATION_STATES } from '@autopilot/contracts';
import { NAV_SECTIONS } from '../src/lib/nav.js';
import { FIXTURE_PIPELINE } from '../src/pipeline/fixture.js';
import { PIPELINE_COLUMNS, STATE_LABEL } from '../src/pipeline/view.js';
import {
  FIXTURE_APPLICATION_ID,
  FIXTURE_FIRST_COVER_ID,
  FIXTURE_NEEDS_YOU_ID,
} from '../src/review/fixture.js';
import { FIXTURE_PREP_PACK } from '../src/interviews/fixture.js';
import { horizontalOverflow, PHONE_CONTEXT, tapTargetViolations } from './phone-checks.js';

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
    env: {
      ...process.env,
      NODE_ENV: 'production',
      NEXT_TELEMETRY_DISABLED: '1',
      AUTOPILOT_E2E_BUILD: '1',
    },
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

const PAGES = [...NAV_SECTIONS.map((s) => s.href), '/onboarding'];

/**
 * A page after a server action is still navigating when its heading is already there, and axe's
 * `document-title` rule can run before the title is in the document. Wait for the load and a title.
 */
async function settled(page: Page): Promise<Page> {
  await page.waitForLoadState('load');
  await page.waitForFunction(() => document.title.trim().length > 0);
  return page;
}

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

describe('session through the API (T-103)', () => {
  const ID = '0190f000-0000-7000-8000-00000000000a';
  let api: Server;
  let web: ChildProcess;
  let webBase = '';
  const calls: { path: string; cookie: string | undefined }[] = [];

  beforeAll(async () => {
    api = createHttpServer((req, res) => {
      const cookie = req.headers.cookie;
      calls.push({ path: req.url ?? '', cookie });
      res.setHeader('content-type', 'application/json');
      if (req.url === '/v1/auth/me') {
        const ok = cookie?.includes('__Host-ap_session=good') === true;
        const pending = cookie?.includes('__Host-ap_session=pending') === true;
        if (!ok && !pending) {
          res.statusCode = 401;
          res.end(
            JSON.stringify({ error: { code: 'unauthenticated', message: 'no', requestId: 'r' } }),
          );
          return;
        }
        res.end(
          JSON.stringify({ userId: ID, audience: 'web', stepUpFresh: false, linkPending: pending }),
        );
      } else if (req.url === '/v1/auth/sign-out') {
        res.setHeader('set-cookie', '__Host-ap_session=; Path=/; Max-Age=0; Secure; HttpOnly');
        res.end(JSON.stringify({ ok: true }));
      } else if (req.url === '/v1/auth/sign-in') {
        res.end(JSON.stringify({ authorizationUrl: 'https://auth.example.test/authorize?x=1' }));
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

  it('a valid session cookie opens the app; the cookie is forwarded to the API', async () => {
    const res = await fetch(`${webBase}/menu`, {
      headers: { cookie: '__Host-ap_session=good; tracker=1' },
    });
    expect(res.status).toBe(200);
    expect(calls.at(-1)).toEqual({ path: '/v1/auth/me', cookie: '__Host-ap_session=good' });
  });

  it('no cookie, a rejected cookie or a pending account link send the user to /login', async () => {
    const anon = await fetch(`${webBase}/menu`, { redirect: 'manual' });
    expect(anon.headers.get('location')).toBe('/login');
    const bad = await fetch(`${webBase}/menu`, {
      redirect: 'manual',
      headers: { cookie: '__Host-ap_session=stale' },
    });
    expect(bad.headers.get('location')).toBe('/login');
    const pending = await fetch(`${webBase}/menu`, {
      redirect: 'manual',
      headers: { cookie: '__Host-ap_session=pending' },
    });
    expect(pending.headers.get('location')).toBe('/login?reason=link_pending');
  });

  it('sign-in redirects to the provider URL the API returned', async () => {
    const res = await fetch(`${webBase}/auth/login`, { redirect: 'manual' });
    expect(res.status).toBe(303);
    expect(res.headers.get('location')).toBe('https://auth.example.test/authorize?x=1');
  });

  it('sign-out is same-origin POST only, sends the CSRF header and passes the cleared cookies back', async () => {
    const cross = await fetch(`${webBase}/auth/logout`, {
      method: 'POST',
      headers: { origin: 'http://evil.test' },
    });
    expect(cross.status).toBe(403);
    const get = await fetch(`${webBase}/auth/logout`);
    expect(get.status).toBe(405);
    const ok = await fetch(`${webBase}/auth/logout`, {
      method: 'POST',
      headers: { origin: webBase, cookie: '__Host-ap_session=good; __Host-ap_csrf=tok.en' },
    });
    expect(ok.status).toBe(204);
    expect(ok.headers.getSetCookie()[0]).toContain('__Host-ap_session=;');
  });
});

describe('review and approve screen (T-412)', () => {
  const AXE_TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'];

  it.each([FIXTURE_APPLICATION_ID, FIXTURE_NEEDS_YOU_ID])(
    '/review/%s has no axe violations',
    async (id) => {
      const page = await (await browser.newContext()).newPage();
      await page.goto(`${base}/review/${id}`);
      await page.locator('h1').waitFor();
      await page.locator('details summary', { hasText: 'Edit this line' }).first().click();
      const results = await new AxeBuilder({ page }).withTags(AXE_TAGS).analyze();
      expect(results.violations.map((v) => `${v.id}: ${v.help}`)).toEqual([]);
      await page.close();
    },
  );

  it('shows the source facts under a bullet and never shows a sensitive answer', async () => {
    const page = await (await browser.newContext()).newPage();
    await page.goto(`${base}/review/${FIXTURE_APPLICATION_ID}`);
    await page.locator('summary', { hasText: 'Source facts (1)' }).first().click();
    await page.getByText('Migrated the orders database to PostgreSQL with no downtime.').waitFor();
    expect(await page.content()).not.toContain('SECRET-VALUE-NEVER-SHOWN');
    await page.close();
  });

  it('re-validates an edit: an invented number is refused, a faithful edit is saved', async () => {
    const page = await (await browser.newContext()).newPage();
    await page.goto(`${base}/review/${FIXTURE_APPLICATION_ID}`);
    const first = page.locator('details', { hasText: 'Edit this line' }).first();
    await first.locator('summary').click();
    await first
      .locator('textarea')
      .fill('Moved the orders database to PostgreSQL and cut cost by 73%.');
    await first.getByRole('button', { name: 'Check and save' }).click();
    await page.getByRole('alert').getByText('That edit was not saved').first().waitFor();
    expect(await page.content()).toContain(
      'Moved the orders database to PostgreSQL with no downtime.',
    );

    const again = page.locator('details', { hasText: 'Edit this line' }).first();
    // The failed line opens itself so the user sees what to fix.
    expect(await again.evaluate((el) => (el as HTMLDetailsElement).open)).toBe(true);
    await again
      .locator('textarea')
      .fill('Moved the orders database to PostgreSQL without downtime.');
    await again.getByRole('button', { name: 'Check and save' }).click();
    await page.getByRole('status').getByText('Saved.').first().waitFor();
    // The toast can show before the refreshed page does.
    await expect.poll(() => page.content()).toContain('without downtime.');
    await page.close();
  });

  it('keeps Approve off while a question needs the user, and on when ready', async () => {
    const page = await (await browser.newContext()).newPage();
    await page.goto(`${base}/review/${FIXTURE_NEEDS_YOU_ID}`);
    const approve = page.getByRole('button', { name: 'Approve and open in extension' });
    expect(await approve.isDisabled()).toBe(true);
    await page.getByText('Answer the questions marked').waitFor();
    await page.goto(`${base}/review/${FIXTURE_APPLICATION_ID}`);
    const ready = page.getByRole('button', { name: 'Approve and open in extension' });
    expect(await ready.isDisabled()).toBe(false);
    await ready.click();
    await page.getByRole('status').getByText('Approved, ready to submit').first().waitFor();
    expect(await page.getByRole('button', { name: 'Approve and open in extension' }).count()).toBe(
      0,
    );
    await page.close();
  });

  it('skips an application with a confirmation', async () => {
    const page = await (await browser.newContext()).newPage();
    await page.goto(`${base}/review/${FIXTURE_NEEDS_YOU_ID}`);
    await page.getByRole('button', { name: 'Skip', exact: true }).click();
    await page.getByRole('status').getByText('Skipped.').first().waitFor();
    await page.close();
  });

  it.each([
    // Width alone decides the copy: a phone agent at desktop width gets the desktop copy.
    ['phone width', { width: 390, height: 844 }, true],
    ['desktop width', { width: 1280, height: 800 }, false],
  ] as const)('once approved, at %s, says where to submit (T-732)', async (_n, viewport, phone) => {
    const context = await browser.newContext({
      viewport,
      ...(phone ? {} : { userAgent: PHONE_CONTEXT.userAgent }),
    });
    const page = await context.newPage();
    await page.goto(`${base}/review/${FIXTURE_APPLICATION_ID}`);
    // The fixture keeps its approval between tests, so approve only if no test has yet.
    const approve = page.getByRole('button', { name: 'Approve and open in extension' });
    if ((await approve.count()) > 0) await approve.click();
    await page.getByRole('status').getByText('Approved, ready to submit').first().waitFor();
    const handoff = page.getByText('Open Autopilot in Chrome on your computer to submit.');
    const extension = page.getByText('It will open in the extension for you to submit.');
    expect(await handoff.isVisible()).toBe(phone);
    expect(await extension.isVisible()).toBe(!phone);
    await context.close();
  });

  it('keeps Approve off until the first cover letter is approved', async () => {
    const page = await (await browser.newContext()).newPage();
    await page.goto(`${base}/review/${FIXTURE_FIRST_COVER_ID}`);
    const approve = page.getByRole('button', { name: 'Approve and open in extension' });
    expect(await approve.isDisabled()).toBe(true);
    const results = await new AxeBuilder({ page }).withTags(AXE_TAGS).analyze();
    expect(results.violations.map((v) => `${v.id}: ${v.help}`)).toEqual([]);
    await page.getByRole('button', { name: 'Approve this cover letter' }).click();
    await page.getByRole('status').getByText('Cover letter approved.').first().waitFor();
    // The toast shows before the refreshed page does.
    await expect.poll(() => approve.isDisabled()).toBe(false);
    await page.close();
  });

  it('shows the not-found page for an id that is not a uuid', async () => {
    const page = await (await browser.newContext()).newPage();
    await page.goto(`${base}/review/not-an-id`);
    await page.getByText('Page not found', { exact: false }).first().waitFor();
    await page.close();
  });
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
        res.end(JSON.stringify({ items: open ? [item, selfId] : [] }));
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
    const results = await new AxeBuilder({ page })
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
    expect(await page.getByText('Nothing needs you right now').count()).toBe(1);
    await context.close();
  });
});

describe('applications pipeline (T-505)', () => {
  const axe = async (page: Awaited<ReturnType<Browser['newPage']>>) =>
    (
      await new AxeBuilder({ page })
        .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
        .analyze()
    ).violations.map((v) => `${v.id}: ${v.help}`);

  it('board shows every state of the state machine and has no axe violations', async () => {
    const page = await (await browser.newContext()).newPage();
    await page.goto(`${base}/applications`);
    await page.locator('h1').waitFor();
    const text = await page.locator('main').innerText();
    for (const label of Object.values(STATE_LABEL)) expect(text, label).toContain(label);
    expect(await page.locator('.ap-board__column h2').count()).toBe(PIPELINE_COLUMNS.length);
    expect(await axe(page)).toEqual([]);
    await page.close();
  });

  it('table view sorts and filters, and has no axe violations', async () => {
    const page = await (await browser.newContext()).newPage();
    await page.goto(`${base}/applications?view=table&sort=strength&profile=Backend`);
    await page.locator('table').waitFor();
    const rows = await page.locator('tbody tr').count();
    expect(rows).toBeGreaterThan(0);
    expect(rows).toBeLessThan(APPLICATION_STATES.length);
    expect(await page.locator('tbody tr td:nth-child(3)').allInnerTexts()).toEqual(
      Array(rows).fill('Backend'),
    );
    expect(await axe(page)).toEqual([]);
    await page.close();
  });

  it('lists ready applications first under "Ready to submit on your computer" at 390 px (T-732)', async () => {
    const context = await browser.newContext({ ...PHONE_CONTEXT });
    const page = await context.newPage();
    await page.goto(`${base}/applications`);
    const heading = page.getByRole('heading', { name: 'Ready to submit on your computer' });
    await heading.waitFor();
    const approved = FIXTURE_PIPELINE.find((a) => a.state === 'approved');
    const link = page
      .locator('section[aria-labelledby="ready"]')
      .getByRole('link', { name: `${approved?.title ?? ''}, ${approved?.company ?? ''}` });
    expect(await link.getAttribute('href')).toBe(`/applications/${approved?.id ?? ''}`);
    // The section comes before the board.
    const order = await page.evaluate(() => {
      const ready = document.querySelector('section[aria-labelledby="ready"]');
      const board = document.querySelector('.ap-board');
      return ready !== null && board !== null
        ? ready.compareDocumentPosition(board) & Node.DOCUMENT_POSITION_FOLLOWING
        : 0;
    });
    expect(order).not.toBe(0);
    expect(await page.locator('section[aria-labelledby="ready"]').getByRole('button').count()).toBe(
      0,
    );
    expect(await tapTargetViolations(page)).toEqual([]);
    expect(await horizontalOverflow(page)).toBe(0);
    expect(await axe(page)).toEqual([]);
    await context.close();
  });

  it('an application page shows timeline, linked emails and strength; a bad id shows not found', async () => {
    const page = await (await browser.newContext()).newPage();
    await page.goto(`${base}/applications/${FIXTURE_PIPELINE[0]?.id ?? ''}`);
    await page.locator('h1').waitFor();
    for (const h of ['Strength', 'Timeline', 'Linked emails'])
      expect(await page.getByRole('heading', { name: h }).count()).toBe(1);
    expect(await axe(page)).toEqual([]);
    // The shell streams (loading.tsx), so the status is already sent: the not-found page shows.
    await page.goto(`${base}/applications/not-a-uuid`);
    await page.locator('h1, h2').first().waitFor();
    expect(await page.locator('main').innerText()).toContain('Page not found');
    await page.close();
  });
});

describe('interview queue (T-506)', () => {
  it('shows the three buckets, links only verified senders, and has no axe violations', async () => {
    const page = await (await browser.newContext()).newPage();
    await page.goto(`${base}/interviews`);
    await page.locator('h1').waitFor();
    for (const h of [/Ready to schedule/, /Upcoming/, /Follow-ups/])
      expect(await page.getByRole('heading', { name: h }).count()).toBe(1);
    const links = await page.locator('main a[target="_blank"]').count();
    expect(links).toBe(3);
    expect(await page.locator('main').innerText()).toContain('could not verify the sender');
    const results = await new AxeBuilder({ page })
      .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
      .analyze();
    expect(results.violations.map((v) => `${v.id}: ${v.help}`)).toEqual([]);
    await page.close();
  });

  it('prep pack (T-601): every tab renders with no axe violations, and the queue links to it', async () => {
    const page = await (await browser.newContext()).newPage();
    await page.goto(`${base}/interviews`);
    await page.locator('h1').waitFor();
    expect(await page.getByRole('link', { name: 'Prep for this interview' }).count()).toBe(5);
    const prep = `${base}/interviews/${FIXTURE_PREP_PACK.itemId}/prep`;
    const axe = async () =>
      (
        await new AxeBuilder({ page })
          .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
          .analyze()
      ).violations.map((v) => `${v.id}: ${v.help}`);
    const expected: Record<string, string> = {
      questions: 'Stories to use: Checkout latency',
      stories: 'Your words',
      gaps: 'The posting asks for Terraform',
      ask: 'How does the team handle on-call?',
      company: 'The platform team runs Go services on Postgres and Kafka. [1][2]',
    };
    for (const [tab, text] of Object.entries(expected)) {
      await page.goto(`${prep}?tab=${tab}`);
      await page.locator('h1').waitFor();
      expect(
        await page
          .locator('nav[aria-label="Prep sections"] [aria-current="page"]')
          .getAttribute('href'),
      ).toBe(`/interviews/${FIXTURE_PREP_PACK.itemId}/prep?tab=${tab}`);
      expect(await page.locator('main').innerText()).toContain(text);
      expect(await axe(), tab).toEqual([]);
    }
    expect(await page.getByRole('button', { name: 'Rebuild for this stage' }).isEnabled()).toBe(
      true,
    );
    await page.close();
  });

  it('prep pack (T-720): a refused rebuild shows beside the form, with no redirect and no query string', async () => {
    const page = await (await browser.newContext()).newPage();
    const prep = `${base}/interviews/${FIXTURE_PREP_PACK.itemId}/prep`;
    await page.goto(prep);
    await page.locator('h1').waitFor();
    await page.getByRole('button', { name: 'Rebuild for this stage' }).click();
    await page
      .getByText('Interview prep is not available right now. Nothing was changed.')
      .first()
      .waitFor();
    expect(page.url()).toBe(prep);
    expect(await page.getByRole('button', { name: 'Rebuild for this stage' }).isEnabled()).toBe(
      true,
    );
    await page.close();
  });

  it('prep pack (T-720): a story edit that is too short is refused inline and axe stays clean', async () => {
    const page = await (await browser.newContext()).newPage();
    const prep = `${base}/interviews/${FIXTURE_PREP_PACK.itemId}/prep?tab=stories`;
    await page.goto(prep);
    await page.locator('h1').waitFor();
    await page.getByText('Edit in your words').first().click();
    await page.getByLabel('Title').first().fill('ab');
    await page.getByRole('button', { name: 'Save my words' }).first().click();
    await page
      .getByText('That could not be saved. Check the text and try again.')
      .first()
      .waitFor();
    expect(page.url()).toBe(prep);
    const results = await new AxeBuilder({ page })
      .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
      .analyze();
    expect(results.violations.map((v) => `${v.id}: ${v.help}`)).toEqual([]);
    await page.close();
  });

  it('prep pack (T-601): rebuilding is disabled while a build runs; an unknown id shows not found', async () => {
    const page = await (await browser.newContext()).newPage();
    await page.goto(`${base}/interviews/60000000-0000-4000-8000-000000000002/prep`);
    await page.locator('h1').waitFor();
    expect(await page.locator('main').innerText()).toContain('being rebuilt');
    expect(await page.getByRole('button', { name: 'Rebuilding…' }).isDisabled()).toBe(true);
    // The app layout streams, so the status is already sent; the not-found page is what shows.
    await page.goto(`${base}/interviews/60000000-0000-4000-8000-000000000099/prep`);
    await page.getByText('Page not found').waitFor();
    await page.close();
  });
});

describe('interview practice (T-602 part 4)', () => {
  const axeAll = async (page: Awaited<ReturnType<Browser['newPage']>>) =>
    (
      await new AxeBuilder({ page })
        .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
        .analyze()
    ).violations.map((v) => `${v.id}: ${v.help}`);

  it('lists questions, scores a typed answer with highlighted quotes, deletes it, and never asks for the mic (AC 3, AC 4)', async () => {
    const context = await browser.newContext();
    const prompts: string[] = [];
    await context.exposeBinding('__micAsked', (_s, name: string) => void prompts.push(name));
    await context.addInitScript(() => {
      const md = navigator.mediaDevices as MediaDevices | undefined;
      if (md)
        md.getUserMedia = () => {
          (window as unknown as { __micAsked(n: string): unknown }).__micAsked('getUserMedia');
          return Promise.reject(new DOMException('blocked', 'NotAllowedError'));
        };
    });
    const page = await context.newPage();
    await page.goto(`${base}/interviews/practice`);
    await page.locator('h1').waitFor();
    expect(await page.getByRole('button', { name: 'Practice this question' }).count()).toBe(3);
    expect(await axeAll(page)).toEqual([]);

    await page.getByRole('button', { name: 'Practice this question' }).first().click();
    await page.waitForURL(/\/interviews\/practice\/[0-9a-f-]{36}$/);
    await page.getByLabel('Your answer').waitFor();
    await page.waitForFunction(() => document.title !== ''); // metadata streams after the shell
    expect(await axeAll(page)).toEqual([]);

    // Too short: a clear error, nothing scored.
    await page.getByLabel('Your answer').fill('Too short.');
    await page.getByRole('button', { name: 'Get feedback' }).click();
    await page.locator('main [role="alert"]').waitFor();
    expect(await page.locator('main [role="alert"]').innerText()).toContain('at least 15 words');

    const answer =
      'On my last team I disagreed with a teammate about the rollout plan so I wrote down both options and we tested them together and chose the safer one and errors fell by forty percent.';
    await page.getByLabel('Your answer').fill(answer);
    await page.getByRole('button', { name: 'Get feedback' }).click();
    await page.getByRole('heading', { name: 'Your feedback' }).waitFor();
    await page.waitForFunction(() => document.title !== '');
    expect(await page.locator('mark').count()).toBe(1);
    expect(await page.locator('[data-testid="transcript"]').innerText()).toBe(answer);
    expect(await axeAll(page)).toEqual([]);

    await page.getByRole('button', { name: 'Delete this practice' }).click();
    await page.waitForURL(/\/interviews\/practice\?notice=deleted/);
    expect(
      await page.locator('main [role="status"]', { hasText: 'deleted' }).innerText(),
    ).toContain('deleted');
    expect(prompts).toEqual([]);
    await page.close();
    await context.close();
  });

  it('voice: consent first, the mic opens only on Start, replay, send, and Type instead stays (AC 4, AC 5)', async () => {
    const context = await browser.newContext();
    const prompts: string[] = [];
    await context.exposeBinding('__micAsked', (_s, name: string) => void prompts.push(name));
    await context.addInitScript(() => {
      const stream = { getTracks: () => [{ stop: () => undefined }] };
      const md = navigator.mediaDevices as MediaDevices | undefined;
      if (md)
        md.getUserMedia = () => {
          (window as unknown as { __micAsked(n: string): unknown }).__micAsked('getUserMedia');
          return Promise.resolve(stream as unknown as MediaStream);
        };
      class FakeRecorder {
        static isTypeSupported = () => true;
        state = 'inactive';
        mimeType = 'audio/webm;codecs=opus';
        stream = stream;
        ondataavailable: ((e: { data: Blob }) => void) | null = null;
        onstop: (() => void) | null = null;
        start() {
          this.state = 'recording';
        }
        stop() {
          this.state = 'inactive';
          this.ondataavailable?.({ data: new Blob([new Uint8Array([1, 2, 3, 4])]) });
          this.onstop?.();
        }
      }
      (window as unknown as { MediaRecorder: unknown }).MediaRecorder = FakeRecorder;
    });
    const page = await context.newPage();
    await page.goto(`${base}/interviews/practice`);
    await page.getByRole('button', { name: 'Allow voice practice' }).waitFor();
    expect(await page.locator('main').innerText()).toContain('deleted after transcription');
    expect(await page.getByRole('button', { name: 'Answer out loud' }).count()).toBe(0);
    expect(await axeAll(page)).toEqual([]);

    await page.getByRole('button', { name: 'Allow voice practice' }).click();
    await page.getByRole('button', { name: 'Switch voice practice off' }).waitFor();
    await page.getByRole('button', { name: 'Answer out loud' }).first().click();
    await page.waitForURL(/\/interviews\/practice\/[0-9a-f-]{36}$/);
    await page.getByRole('button', { name: 'Start recording' }).waitFor();
    await page.waitForFunction(() => document.title !== '');
    expect(prompts).toEqual([]);
    expect(await page.getByRole('button', { name: 'Type instead' }).count()).toBe(1);
    expect(await axeAll(page)).toEqual([]);

    await page.getByRole('button', { name: 'Start recording' }).click();
    await page.getByRole('button', { name: 'Stop recording' }).waitFor();
    expect(prompts).toEqual(['getUserMedia']);
    await page.getByRole('button', { name: 'Stop recording' }).click();
    await page.getByLabel('Your recording').waitFor();
    expect(await axeAll(page)).toEqual([]);
    await page.getByRole('button', { name: 'Get feedback' }).click();
    await page.waitForFunction(() => document.body.innerText.includes('Scoring your answer'));
    await page.close();

    // Type instead: a typed session for the same question, and the voice one is gone.
    const other = await context.newPage();
    await other.goto(`${base}/interviews/practice`);
    await other.getByRole('button', { name: 'Answer out loud' }).nth(1).click();
    await other.getByRole('button', { name: 'Type instead' }).click();
    await other.getByLabel('Your answer').waitFor();
    await other.close();
    await context.close();
  });

  it('an unknown session id shows not found', async () => {
    const page = await (await browser.newContext()).newPage();
    await page.goto(`${base}/interviews/practice/018f0000-0000-7000-8000-00000000ffff`);
    await page.locator('h1, h2').first().waitFor();
    expect(await page.locator('main').innerText()).toContain('Page not found');
    await page.close();
  });
});

describe('outreach contacts and opt-out (T-604)', () => {
  const axe = async (page: Awaited<ReturnType<Browser['newPage']>>) =>
    (
      await new AxeBuilder({ page })
        .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
        .analyze()
    ).violations.map((v) => `${v.id}: ${v.help}`);

  it('the contacts page has its add form, an honest unavailable state, and no axe violations', async () => {
    const page = await (await browser.newContext()).newPage();
    await page.goto(`${base}/contacts`);
    await page.locator('h1').waitFor();
    expect(await page.getByRole('heading', { name: 'Add a contact' }).count()).toBe(1);
    expect(await page.locator('main').innerText()).toContain('Could not load your contacts');
    expect(await axe(page)).toEqual([]);
    await page.close();
  });

  it('the opt-out page needs no session, rejects a bad address, and has no axe violations', async () => {
    const page = await (await browser.newContext()).newPage();
    await page.goto(`${base}/optout`);
    await page.locator('h1').waitFor();
    expect(new URL(page.url()).pathname).toBe('/optout');
    expect(await axe(page)).toEqual([]);
    await page.getByLabel('Your email address').fill('not-an-address@x');
    await page.getByRole('button', { name: 'Stop emails to this address' }).click();
    await page.waitForURL(/\/optout\?result=/);
    expect(await page.locator('main').innerText()).toMatch(/unavailable|valid email/);
    expect(await axe(page)).toEqual([]);
    await page.close();
  });
});

describe('responsive shell (T-719 part 2)', () => {
  const PHONE = { width: 390, height: 844 };

  it('on a phone the page title is above the fold and no nav link shows before Menu is pressed', async () => {
    const page = await (await browser.newContext({ viewport: PHONE })).newPage();
    await page.goto(`${base}/jobs`);
    await page.locator('h1').waitFor();
    const box = await page.locator('h1').boundingBox();
    expect(box?.y ?? 9999).toBeLessThan(160);
    expect(await page.getByRole('link', { name: 'Applications', exact: true }).isVisible()).toBe(
      false,
    );
    await page.close();
  });

  it('the drawer opens from Menu, traps focus, closes on Escape and returns focus', async () => {
    const page = await (await browser.newContext({ viewport: PHONE })).newPage();
    await page.goto(`${base}/jobs`);
    const menu = page.getByRole('button', { name: 'Menu', exact: true });
    await menu.waitFor();
    await menu.click();
    const drawer = page.getByRole('dialog', { name: 'Menu' });
    await drawer.waitFor();
    expect(await menu.getAttribute('aria-expanded')).toBe('true');
    for (let i = 0; i < 30; i++) {
      await page.keyboard.press('Tab');
      // The platform keeps focus inside the dialog; at the ends it may rest on the browser itself
      // (activeElement is then the body), but never on the page behind.
      const behind = await drawer.evaluate((d) => {
        const a = document.activeElement;
        return a !== null && a !== document.body && !d.contains(a);
      });
      expect(behind).toBe(false);
    }
    await page.keyboard.press('Escape');
    await drawer.waitFor({ state: 'hidden' });
    expect(await menu.evaluate((b) => b === document.activeElement)).toBe(true);
    await page.close();
  });

  it('following a link in the drawer closes it', async () => {
    const page = await (await browser.newContext({ viewport: PHONE })).newPage();
    await page.goto(`${base}/jobs`);
    await page.getByRole('button', { name: 'Menu', exact: true }).click();
    const drawer = page.getByRole('dialog', { name: 'Menu' });
    await drawer.getByRole('link', { name: 'Applications', exact: true }).click();
    await page.waitForURL('**/applications');
    await drawer.waitFor({ state: 'hidden' });
    await page.close();
  });

  it('without JavaScript the Menu control is a link to a page with the same navigation', async () => {
    const ctx = await browser.newContext({ viewport: PHONE, javaScriptEnabled: false });
    const page = await ctx.newPage();
    await page.goto(`${base}/jobs`);
    await page.getByRole('link', { name: 'Menu' }).click();
    await page.waitForURL('**/menu');
    for (const s of NAV_SECTIONS)
      expect(await page.getByRole('link', { name: s.label, exact: true }).count()).toBeGreaterThan(
        0,
      );
    await ctx.close();
  });

  it('on a desktop the sidebar shows and the Menu button does not', async () => {
    const page = await (
      await browser.newContext({ viewport: { width: 1280, height: 800 } })
    ).newPage();
    await page.goto(`${base}/jobs`);
    await page.locator('h1').waitFor();
    expect(await page.getByRole('link', { name: 'Applications', exact: true }).isVisible()).toBe(
      true,
    );
    expect(await page.getByRole('button', { name: 'Menu', exact: true }).isVisible()).toBe(false);
    await page.close();
  });

  it.each(['light', 'dark'])(
    'every shell page has no axe violations in the %s theme',
    async (theme) => {
      const ctx = await browser.newContext();
      await ctx.addCookies([{ name: 'ap_theme', value: theme, url: base }]);
      const page = await ctx.newPage();
      for (const path of [...PAGES, '/menu']) {
        await page.goto(base + path);
        await page.locator('h1').waitFor();
        expect(await page.locator('html').getAttribute('data-theme')).toBe(theme);
        const results = await new AxeBuilder({ page })
          .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
          .analyze();
        expect(
          results.violations.map((v) => `${v.id}: ${v.help}`),
          path,
        ).toEqual([]);
      }
      await ctx.close();
    },
  );

  it('no element on any shell page has a style attribute', async () => {
    const page = await (await browser.newContext({ viewport: PHONE })).newPage();
    for (const path of PAGES) {
      await page.goto(base + path);
      await page.locator('h1').waitFor();
      // Next's route announcer (a visually hidden live region) is the one framework element
      // that sets style attributes; they are applied by script, which the CSP does not restrict.
      const styled = await page.$$eval('[style]', (els) =>
        els
          .filter((e) => {
            const root = e.getRootNode();
            const host = root instanceof ShadowRoot ? root.host.tagName : '';
            return host !== 'NEXT-ROUTE-ANNOUNCER' && e.tagName !== 'NEXT-ROUTE-ANNOUNCER';
          })
          .map((e) => `${e.tagName} ${e.getAttribute('style') ?? ''}`),
      );
      expect(styled, path).toEqual([]);
    }
    await page.close();
  });

  it('the top-bar account button has an accessible name at phone width', async () => {
    const page = await (
      await browser.newContext({ viewport: { width: 375, height: 800 } })
    ).newPage();
    await page.goto(`${base}/jobs`);
    await page.locator('h1').waitFor();
    const button = page.getByRole('button', { name: /Your account/ });
    expect(await button.count()).toBe(1);
    expect(await button.isVisible()).toBe(true);
    await page.close();
  });

  it('the account menu opens, closes on Escape and returns focus', async () => {
    const page = await (
      await browser.newContext({ viewport: { width: 1280, height: 800 } })
    ).newPage();
    await page.goto(`${base}/jobs`);
    const button = page.locator('.ap-shell__nav .ap-account__button');
    await button.click();
    expect(await button.getAttribute('aria-expanded')).toBe('true');
    await page.keyboard.press('Escape');
    expect(await button.getAttribute('aria-expanded')).toBe('false');
    expect(await button.evaluate((b) => b === document.activeElement)).toBe(true);
    await page.close();
  });
});

describe('profiles (T-721)', () => {
  const USER = '0190f000-0000-7000-8000-0000000000a1';
  const TITLE_A = '0190f000-0000-7000-8000-0000000002a1';
  const TITLE_B = '0190f000-0000-7000-8000-0000000002b2';
  let api: Server;
  let web: ChildProcess;
  let webBase = '';
  const bodies: unknown[] = [];
  interface FakeProfile {
    id: string;
    name: string;
    isDefault: boolean;
    archivedAt: string | null;
    [k: string]: unknown;
  }
  const mk = (n: number, over: Partial<FakeProfile> = {}): FakeProfile => ({
    id: `0190f000-0000-7000-8000-0000000001${String(n).padStart(2, '0')}`,
    name: `Profile ${String(n)}`,
    isDefault: n === 1,
    autonomy: null,
    dailyCap: null,
    weeklyCap: null,
    fitThreshold: null,
    contactEmailOverride: null,
    archivedAt: null,
    createdAt: `2026-12-0${String(n)}T00:00:00.000Z`,
    titles: [],
    resumeVariants: [],
    ...over,
  });
  let profiles: FakeProfile[] = [];
  let prefs: Record<string, unknown> = {};
  const overrides = new Set<string>();

  beforeAll(async () => {
    api = createHttpServer((req, res) => {
      res.setHeader('content-type', 'application/json');
      const url = req.url ?? '';
      const send = (status: number, v: unknown) => {
        res.statusCode = status;
        res.end(JSON.stringify(v));
      };
      const idOf = /\/v1\/profiles\/([0-9a-f-]{36})\/([a-z-]+)$/.exec(url);
      const plain = /^\/v1\/profiles\/([0-9a-f-]{36})$/.exec(url);
      if (url === '/v1/auth/me') {
        send(200, { userId: USER, audience: 'web', stepUpFresh: false, linkPending: false });
      } else if (url.startsWith('/v1/catalog/titles')) {
        const q = new URL(url, 'http://x').searchParams.get('q') ?? '';
        const all = [
          { id: TITLE_A, title: 'Platform Engineer', familyName: 'Software', seniority: null },
          {
            id: TITLE_B,
            title: 'Site Reliability Engineer',
            familyName: 'Software',
            seniority: null,
          },
        ].filter((t) => t.title.toLowerCase().includes(q.toLowerCase()));
        send(200, {
          hits: all,
          attributions: [
            {
              tag: 'onet',
              text: 'Title data: O*NET.',
              licence: 'CC BY 4.0',
              url: 'https://example.com/cc',
            },
          ],
        });
      } else if (idOf !== null && idOf[2] === 'preferences') {
        let raw = '';
        req.on('data', (c: Buffer) => (raw += c.toString()));
        req.on('end', () => {
          if (req.method === 'PUT') {
            const body = JSON.parse(raw) as Record<string, unknown>;
            bodies.push(body);
            if (typeof body.compFloor === 'number' && body.compFloor > 5_000_000) {
              send(400, {
                error: {
                  code: 'invalid_request',
                  message: 'x',
                  traceId: 't',
                  details: [{ path: 'body.compFloor', code: 'too_big' }],
                },
              });
              return;
            }
            prefs = { ...prefs, ...body };
          }
          send(200, { profileId: idOf[1], ...prefs });
        });
      } else if (idOf !== null && idOf[2] === 'resolved') {
        send(200, {
          settings: { autonomy: 'manual', dailyCap: 10, weeklyCap: 50, fitThreshold: 70 },
          allowance: { day: 10, week: 50 },
          intents: [
            {
              key: 'notice_period',
              rule: 'profile_overridable',
              kind: overrides.has('notice_period') ? 'profile_override' : 'account',
            },
            { key: 'legal_name', rule: 'account_only', kind: 'account' },
          ],
          ignoredOverrides: [],
        });
      } else if (/\/overrides\//.test(url)) {
        let raw = '';
        req.on('data', (c: Buffer) => (raw += c.toString()));
        req.on('end', () => {
          const key = url.split('/overrides/')[1] ?? '';
          if (req.method === 'PUT') {
            bodies.push({ override: key, ...(JSON.parse(raw) as object) });
            overrides.add(key);
            send(200, { intentKey: key, confirmedAt: '2026-12-20T00:00:00.000Z' });
          } else {
            bodies.push({ cleared: key });
            overrides.delete(key);
            send(200, { deleted: true });
          }
        });
      } else if (plain !== null && req.method === 'GET') {
        const p = profiles.find((x) => x.id === plain[1]);
        if (p === undefined)
          send(404, { error: { code: 'not_found', message: 'x', traceId: 't' } });
        else send(200, p);
      } else if (plain !== null && req.method === 'PATCH') {
        let raw = '';
        req.on('data', (c: Buffer) => (raw += c.toString()));
        req.on('end', () => {
          const body = JSON.parse(raw) as Record<string, unknown>;
          bodies.push(body);
          if (typeof body.dailyCap === 'number' && body.dailyCap > 25) {
            send(400, {
              error: {
                code: 'invalid_request',
                message: 'x',
                traceId: 't',
                details: [{ path: 'body.dailyCap', code: 'too_big' }],
              },
            });
            return;
          }
          profiles = profiles.map((x) => (x.id === plain[1] ? { ...x, ...body } : x));
          send(
            200,
            profiles.find((x) => x.id === plain[1]),
          );
        });
      } else if (idOf !== null && idOf[2] === 'titles' && req.method === 'PUT') {
        let raw = '';
        req.on('data', (c: Buffer) => (raw += c.toString()));
        req.on('end', () => {
          const body = JSON.parse(raw) as { titles: { titleId: string; priority: number }[] };
          bodies.push(body);
          const names: Record<string, string> = {
            [TITLE_A]: 'Platform Engineer',
            [TITLE_B]: 'Site Reliability Engineer',
          };
          profiles = profiles.map((x) =>
            x.id === idOf[1]
              ? {
                  ...x,
                  titles: body.titles.map((t) => ({
                    titleId: t.titleId,
                    title: names[t.titleId] ?? '',
                    seniorityLevelId: null,
                    priority: t.priority,
                  })),
                }
              : x,
          );
          send(
            200,
            profiles.find((x) => x.id === idOf[1]),
          );
        });
      } else if (url.startsWith('/v1/profiles') && req.method === 'GET' && idOf === null) {
        send(200, { items: profiles });
      } else if (url === '/v1/profiles' && req.method === 'POST') {
        let raw = '';
        req.on('data', (c: Buffer) => (raw += c.toString()));
        req.on('end', () => {
          const body = JSON.parse(raw) as { name?: string };
          bodies.push(body);
          if (typeof body.name !== 'string' || body.name.trim() === '') {
            send(400, {
              error: {
                code: 'invalid_request',
                message: 'x',
                traceId: 't',
                details: [{ path: 'body.name', code: 'too_small' }],
              },
            });
            return;
          }
          const p = mk(profiles.length + 1, { name: body.name, isDefault: false });
          profiles = [...profiles, p];
          send(200, p);
        });
      } else if (idOf !== null && req.method === 'POST') {
        const target = profiles.find((p) => p.id === idOf[1]);
        if (target === undefined) {
          send(404, { error: { code: 'not_found', message: 'x', traceId: 't' } });
          return;
        }
        if (idOf[2] === 'duplicate') {
          profiles = [
            ...profiles,
            mk(profiles.length + 1, { name: `${target.name} (copy)`, isDefault: false }),
          ];
        } else if (idOf[2] === 'make-default') {
          profiles = profiles.map((p) => ({ ...p, isDefault: p.id === target.id }));
        } else if (idOf[2] === 'archive') {
          profiles = profiles.map((p) =>
            p.id === target.id ? { ...p, archivedAt: '2026-12-10T00:00:00.000Z' } : p,
          );
        }
        send(200, target);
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
  afterAll(() => {
    web.kill();
    api.close();
  });
  beforeEach(() => {
    bodies.length = 0;
    profiles = [mk(1)];
    overrides.clear();
    prefs = {
      compFloor: null,
      compTarget: null,
      compCurrency: 'USD',
      compBasis: 'base',
      locations: [],
      workModes: [],
      relocationOk: null,
      companySizes: [],
      industries: [],
      excludedCompanies: [],
      unresolvedCompanyNames: [],
      visaSponsorshipNeeded: null,
      startDate: null,
    };
  });

  const axe = async (page: Page) =>
    (
      await new AxeBuilder({ page: await settled(page) })
        .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
        .analyze()
    ).violations.map((v) => `${v.id}: ${v.help}`);
  const signedIn = () =>
    browser.newContext({
      extraHTTPHeaders: { cookie: '__Host-ap_session=good; __Host-ap_csrf=tok' },
    });
  /** Keyboard only: Tab until the element with this id has focus. */
  async function tabTo(page: Page, id: string) {
    for (let i = 0; i < 60; i++) {
      if ((await page.evaluate(() => document.activeElement?.id)) === id) return;
      await page.keyboard.press('Tab');
    }
    throw new Error(`could not reach #${id} with Tab`);
  }

  it('creates a profile with the keyboard alone, with the API’s field error next to the field', async () => {
    const context = await signedIn();
    const page = await context.newPage();
    await page.goto(`${webBase}/profiles`);
    await page.getByRole('heading', { name: 'Create a profile' }).waitFor();
    expect(await axe(page)).toEqual([]);

    // An empty name: the API's issue appears beside the field and the field is marked invalid.
    await tabTo(page, 'p-name');
    await page.keyboard.press('Enter');
    await page.locator('#p-name-err').waitFor();
    expect(await page.locator('#p-name-err').innerText()).toMatch(/too short/);
    expect(await page.locator('#p-name').getAttribute('aria-invalid')).toBe('true');
    expect(await page.locator('#p-name').getAttribute('aria-describedby')).toBe('p-name-err');
    expect(await axe(page)).toEqual([]);

    // A real name, still keyboard only.
    await page.locator('body').click({ position: { x: 1, y: 1 } });
    await tabTo(page, 'p-name');
    await page.keyboard.type('Platform engineer');
    await page.keyboard.press('Enter');
    await page.getByText('Profile created.').waitFor();
    expect(bodies.at(-1)).toEqual({ name: 'Platform engineer' });
    // Create lands on the new profile's own page.
    await page.getByRole('heading', { level: 1, name: /Platform engineer/ }).waitFor();
    expect(await axe(page)).toEqual([]);
    await context.close();
  });

  it('duplicates, makes default and archives from the list', async () => {
    const context = await signedIn();
    const page = await context.newPage();
    await page.goto(`${webBase}/profiles`);
    await page.getByRole('button', { name: 'Duplicate: Profile 1' }).click();
    await page.getByText('Profile copied').waitFor();
    expect(await page.getByText('Profile 1 (copy)').count()).toBeGreaterThan(0);
    await page.getByRole('button', { name: 'Make default: Profile 1 (copy)' }).click();
    await page.getByText('This is now your default profile.').waitFor();
    await page.getByRole('button', { name: 'Archive: Profile 1', exact: true }).click();
    await page.getByText('Profile archived.').waitFor();
    expect(
      await page.getByRole('button', { name: 'Archive: Profile 1', exact: true }).count(),
    ).toBe(0);
    await page.getByRole('link', { name: 'Show archived profiles' }).click();
    expect(await page.getByText('Archived', { exact: true }).count()).toBe(1);
    expect(await axe(page)).toEqual([]);
    await context.close();
  });

  it('edits settings with the error beside the field, and adds and removes target titles by keyboard', async () => {
    const context = await signedIn();
    const page = await context.newPage();
    const id = profiles[0]?.id ?? '';
    await page.goto(`${webBase}/profiles/${id}`);
    await page.getByRole('heading', { level: 1, name: /Profile 1/ }).waitFor();
    expect(await axe(page)).toEqual([]);

    // A limit the API refuses: its message appears beside the field.
    await page.locator('#s-daily').fill('99');
    await page.getByRole('button', { name: 'Save settings' }).click();
    await page.locator('#s-daily-err').waitFor();
    expect(await page.locator('#s-daily').getAttribute('aria-invalid')).toBe('true');
    expect(await axe(page)).toEqual([]);

    await page.locator('#s-daily').fill('5');
    await page.locator('#s-name').fill('Backend roles');
    await page.getByRole('button', { name: 'Save settings' }).click();
    await page.getByText('Settings saved.').waitFor();
    expect(bodies.at(-1)).toMatchObject({ name: 'Backend roles', dailyCap: 5, weeklyCap: null });

    // Search, add with the keyboard, see the attribution notice, then remove.
    await page.locator('body').click({ position: { x: 1, y: 1 } });
    await tabTo(page, 't-q');
    await page.keyboard.type('platform');
    await page.keyboard.press('Enter');
    await page.getByRole('list', { name: 'Search results' }).waitFor();
    await page.getByText('CC BY 4.0').waitFor();
    expect(await axe(page)).toEqual([]);
    await page.getByRole('button', { name: 'Add Platform Engineer' }).click();
    await page.getByText('Target title added.').waitFor();
    expect(bodies.at(-1)).toEqual({ titles: [{ titleId: TITLE_A, priority: 0 }] });
    await page.getByRole('list', { name: 'Current target titles' }).waitFor();
    await page.getByRole('button', { name: 'Remove Platform Engineer' }).click();
    await page.getByText('Target title removed.').waitFor();
    expect(bodies.at(-1)).toEqual({ titles: [] });
    expect(await axe(page)).toEqual([]);
    await context.close();
  });

  it('saves job preferences with the error beside the field', async () => {
    const context = await signedIn();
    const page = await context.newPage();
    const id = profiles[0]?.id ?? '';
    await page.goto(`${webBase}/profiles/${id}/preferences`);
    await page.getByRole('heading', { level: 1, name: 'Job preferences' }).waitFor();
    expect(await axe(page)).toEqual([]);

    await page.locator('#compFloor').fill('9000000');
    await page.getByRole('button', { name: 'Save preferences' }).click();
    await page.locator('#compFloor-err').waitFor();
    expect(await page.locator('#compFloor').getAttribute('aria-invalid')).toBe('true');
    expect(await axe(page)).toEqual([]);

    await page.locator('#compFloor').fill('150000');
    await page.locator('#locations').fill('Austin, TX | 25\nRemote');
    await page.getByLabel('Remote', { exact: true }).check();
    await page.locator('#relocationOk').selectOption('no');
    await page.getByRole('button', { name: 'Save preferences' }).click();
    await page.getByText('Preferences saved.').waitFor();
    expect(bodies.at(-1)).toMatchObject({
      compFloor: 150000,
      compCurrency: 'USD',
      locations: [{ text: 'Austin, TX', radiusMiles: 25 }, { text: 'Remote' }],
      workModes: ['remote'],
      relocationOk: false,
      visaSponsorshipNeeded: null,
    });
    expect(await axe(page)).toEqual([]);
    await context.close();
  });

  it('sets and clears a per-profile answer; account-only questions are not offered', async () => {
    const context = await signedIn();
    const page = await context.newPage();
    const id = profiles[0]?.id ?? '';
    await page.goto(`${webBase}/profiles/${id}/answers`);
    await page.getByRole('heading', { level: 2, name: 'Notice period' }).waitFor();
    expect(await page.getByText('Legal name').count()).toBe(0);
    expect(await axe(page)).toEqual([]);
    await page.locator('#ov-notice_period').fill('Four weeks');
    await page.getByRole('button', { name: 'Save answer: Notice period' }).click();
    await page.getByText('Answer saved for this profile.').waitFor();
    expect(bodies.at(-1)).toEqual({ override: 'notice_period', value: 'Four weeks' });
    // The saved value is never echoed back.
    expect(await page.getByText('Four weeks').count()).toBe(0);
    await page.getByRole('button', { name: 'Clear answer: Notice period' }).click();
    await page.getByText('Answer cleared.').waitFor();
    expect(bodies.at(-1)).toEqual({ cleared: 'notice_period' });
    expect(await axe(page)).toEqual([]);
    await context.close();
  });
});

describe('answers, self-ID and voice screens (T-722)', () => {
  const USER = '0190f000-0000-7000-8000-0000000000a1';
  const AXE_TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'];
  const SECRET_CHOICE_ID = 'woman';
  const SECRET_CHOICE_LABEL = 'Woman';
  let api: Server;
  let web: ChildProcess;
  let webBase = '';
  let selfIdSaved: string[] | null = null;
  let steppedUp = false;
  let stepUpAsked = 0;
  let answerValue = 'Authorized to work in the United States';
  let banned: string[] = ['synergy'];
  const calls: { method: string; url: string; body: unknown }[] = [];

  beforeAll(async () => {
    api = createHttpServer((req, res) => {
      res.setHeader('content-type', 'application/json');
      const url = req.url ?? '';
      let raw = '';
      req.on('data', (c: Buffer) => (raw += c.toString()));
      req.on('end', () => {
        const body: unknown = raw === '' ? null : JSON.parse(raw);
        calls.push({ method: req.method ?? '', url, body });
        const json = (status: number, v: unknown) => {
          res.statusCode = status;
          res.end(JSON.stringify(v));
        };
        const voice = () => ({
          styleFeatures: null,
          userBannedPhrases: banned,
          globalBannedPhrases: ['passionate about'],
        });
        if (url === '/v1/auth/me') {
          json(200, { userId: USER, audience: 'web', stepUpFresh: false, linkPending: false });
        } else if (url.startsWith('/v1/answers?') && req.method === 'GET') {
          json(200, {
            items: [
              {
                intentKey: 'work_authorization',
                label: 'Work authorization',
                answerType: 'text',
                value: answerValue,
                source: 'user',
                confirmedAt: '2026-12-01T10:00:00.000Z',
              },
            ],
            nextCursor: null,
          });
        } else if (url === '/v1/answers/work_authorization' && req.method === 'PUT') {
          answerValue = (body as { value: string }).value;
          json(200, {
            intentKey: 'work_authorization',
            label: 'Work authorization',
            answerType: 'text',
            value: answerValue,
            source: 'user',
            confirmedAt: '2026-12-20T10:00:00.000Z',
          });
        } else if (url === '/v1/self-id' && req.method === 'GET') {
          json(200, {
            complete: selfIdSaved !== null,
            questions: [
              {
                intentKey: 'eeo_gender',
                label: 'Gender',
                explanation: 'Some employers ask this for equal-opportunity reporting.',
                multi: false,
                required: false,
                options: [
                  { id: SECRET_CHOICE_ID, label: SECRET_CHOICE_LABEL },
                  { id: 'man', label: 'Man' },
                  { id: 'decline', label: 'Decline to answer' },
                ],
                answered: selfIdSaved !== null,
              },
            ],
          });
        } else if (url === '/v1/self-id/eeo_gender' && req.method === 'PUT') {
          selfIdSaved = (body as { choices: string[] }).choices;
          json(200, { intentKey: 'eeo_gender', answered: true });
        } else if (url === '/v1/self-id/eeo_gender' && req.method === 'GET') {
          if (!steppedUp) {
            json(403, {
              error: { code: 'step_up_required', message: 'step up', traceId: 't' },
            });
          } else {
            json(200, { intentKey: 'eeo_gender', choices: selfIdSaved ?? [] });
          }
        } else if (url === '/v1/auth/step-up/challenge') {
          stepUpAsked++;
          json(200, { challengeId: 'chal-1' });
        } else if (url === '/v1/auth/step-up/verify') {
          steppedUp = true;
          json(200, { method: 'totp' });
        } else if (url === '/v1/voice' && req.method === 'GET') {
          json(200, voice());
        } else if (url === '/v1/voice/banned-phrases' && req.method === 'PUT') {
          banned = (body as { phrases: string[] }).phrases;
          json(200, voice());
        } else {
          json(404, {});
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

  const signedIn = () =>
    browser.newContext({
      extraHTTPHeaders: { cookie: '__Host-ap_session=good; __Host-ap_csrf=tok' },
    });
  const axe = async (page: Page) =>
    (await new AxeBuilder({ page }).withTags(AXE_TAGS).analyze()).violations.map(
      (v) => `${v.id}: ${v.help}`,
    );

  it('lists answers, edits one, and passes axe', async () => {
    const context = await signedIn();
    const page = await context.newPage();
    await page.goto(`${webBase}/answers`);
    await page.getByLabel('Work authorization').waitFor();
    expect(await page.getByText('You wrote this').count()).toBe(1);
    expect(await axe(page)).toEqual([]);
    await page.getByLabel('Work authorization').fill('Citizen');
    await page.getByRole('button', { name: 'Save Work authorization' }).click();
    await page.getByText('Answer saved.').waitFor();
    expect(answerValue).toBe('Citizen');
    await context.close();
  });

  it('self-ID: nothing is pre-selected, a saved answer is masked, the value never reaches a URL', async () => {
    const context = await signedIn();
    const page = await context.newPage();
    const urls: string[] = [];
    page.on('request', (r) => urls.push(r.url()));
    await page.goto(`${webBase}/answers/self-id`);
    await page.getByRole('group', { name: 'Gender' }).waitFor();
    expect(await page.locator('input[name="choice"]:checked').count()).toBe(0);
    expect(await page.getByText('Not answered').count()).toBe(1);
    expect(await axe(page)).toEqual([]);
    await page.getByLabel(SECRET_CHOICE_LABEL, { exact: true }).check();
    await page.getByRole('button', { name: 'Save my answer' }).click();
    await page.getByText('Your choice was saved.').waitFor();
    expect(selfIdSaved).toEqual([SECRET_CHOICE_ID]);
    // Saved: the list shows dots only, with nothing pre-selected and the label nowhere checked.
    expect(await page.getByText('••••••').count()).toBe(1);
    expect(await page.locator('input[name="choice"]:checked').count()).toBe(0);
    expect(await axe(page)).toEqual([]);
    for (const u of urls) expect(u).not.toContain(SECRET_CHOICE_ID);
    // Nothing is kept in the browser.
    const stored = await page.evaluate(() =>
      JSON.stringify([
        Object.entries(localStorage),
        Object.entries(sessionStorage),
        document.cookie,
      ]),
    );
    expect(stored).not.toContain(SECRET_CHOICE_ID);
    await context.close();
  });

  it('self-ID: the choice is read only on a tap, after step-up, as a label', async () => {
    const context = await signedIn();
    const page = await context.newPage();
    const urls: string[] = [];
    page.on('request', (r) => urls.push(r.url()));
    const reads = () =>
      calls.filter((c) => c.method === 'GET' && c.url === '/v1/self-id/eeo_gender').length;
    const before = reads();
    await page.goto(`${webBase}/answers/self-id`);
    await page.getByRole('link', { name: 'Show my saved choice for Gender' }).click();
    await page.getByRole('button', { name: 'Show my choice' }).waitFor();
    // Opening and reloading the page reads nothing: the choice is fetched by a tap only.
    await page.reload();
    await page.getByRole('button', { name: 'Show my choice' }).waitFor();
    expect(reads()).toBe(before);
    expect(await page.getByText(SECRET_CHOICE_LABEL, { exact: true }).count()).toBe(0);
    expect(await axe(page)).toEqual([]);
    const doc = await context.request.get(`${webBase}/answers/self-id/eeo_gender`);
    expect(doc.headers()['cache-control']).toContain('no-store');
    expect(await doc.text()).not.toContain(SECRET_CHOICE_LABEL);
    // The first tap meets the step-up wall and moves to the code box.
    await page.getByRole('button', { name: 'Show my choice' }).click();
    await page.getByText('Showing a saved answer needs a recent check').waitFor();
    expect(reads()).toBe(before + 1);
    expect(await page.getByText(SECRET_CHOICE_LABEL, { exact: true }).count()).toBe(0);
    await page.getByRole('button', { name: 'Check it is me' }).click();
    await page.getByLabel('Code from your authenticator app').fill('123456');
    expect(stepUpAsked).toBe(1);
    expect(await axe(page)).toEqual([]);
    await page.getByRole('button', { name: 'Confirm code' }).click();
    // Verifying the code reads nothing either; the next tap does.
    await page.getByRole('button', { name: 'Show my choice' }).waitFor();
    expect(reads()).toBe(before + 1);
    await page.getByRole('button', { name: 'Show my choice' }).click();
    await page.getByText(SECRET_CHOICE_LABEL, { exact: true }).waitFor();
    expect(reads()).toBe(before + 2);
    expect(await page.content()).not.toContain(`"${SECRET_CHOICE_ID}"`);
    expect(await axe(page)).toEqual([]);
    await page.getByRole('button', { name: 'Hide' }).click();
    expect(await page.getByText(SECRET_CHOICE_LABEL, { exact: true }).count()).toBe(0);
    for (const u of urls) expect(u).not.toContain(SECRET_CHOICE_ID);
    expect(page.url()).toBe(`${webBase}/answers/self-id/eeo_gender`);
    await context.close();
  });

  it('voice: shows banned phrases, saves a new list, and passes axe', async () => {
    const context = await signedIn();
    const page = await context.newPage();
    await page.goto(`${webBase}/answers/voice`);
    await page.getByLabel('One phrase per line').waitFor();
    expect(await page.getByLabel('One phrase per line').inputValue()).toBe('synergy');
    expect(await page.getByText('passionate about').count()).toBeGreaterThan(0);
    expect(await axe(page)).toEqual([]);
    await page.getByLabel('One phrase per line').fill('synergy\nleverage\nSynergy');
    await page.getByRole('button', { name: 'Save phrases' }).click();
    await page.getByText('Banned phrases saved.').waitFor();
    expect(banned).toEqual(['synergy', 'leverage']);
    await context.close();
  });
});

describe('experience bank (T-721)', () => {
  const USER = '0190f000-0000-7000-8000-0000000000a1';
  const ITEM = '0190f000-0000-7000-8000-0000000003a1';
  const FACT = '0190f000-0000-7000-8000-0000000004a1';
  let api: Server;
  let web: ChildProcess;
  let webBase = '';
  const bodies: unknown[] = [];
  interface FakeFact {
    id: string;
    itemId: string | null;
    text: string;
    verified: boolean;
    neverUse: boolean;
    isNew: boolean;
    userEdited: boolean;
    origin: 'resume' | 'user';
    hasSource: boolean;
  }
  let facts: FakeFact[] = [];
  let apiBase = '';
  const IMPORT = '0190f000-0000-7000-8000-0000000005a1';
  const UPLOADED = '0190f000-0000-7000-8000-0000000006a1';
  let filePolls = 0;
  let importPolls = 0;
  const importView = (status: string) => ({
    id: IMPORT,
    fileId: UPLOADED,
    status,
    errorCode: null,
    nameCheck: null,
    stats: status === 'review' ? { roles: 1, facts: 3, new: 2, merged: 1 } : null,
    createdAt: '2026-12-19T00:00:00.000Z',
  });
  let items: { id: string; title: string }[] = [];
  const full = (f: FakeFact) => ({ ...f, metric: null, tools: [], isPublic: false });

  beforeAll(async () => {
    api = createHttpServer((req, res) => {
      res.setHeader('content-type', 'application/json');
      const url = req.url ?? '';
      const send = (status: number, v: unknown) => {
        res.statusCode = status;
        res.end(JSON.stringify(v));
      };
      let raw = '';
      req.on('data', (c: Buffer) => (raw += c.toString()));
      req.on('end', () => {
        const body =
          raw === '' || req.method === 'PUT' ? {} : (JSON.parse(raw) as Record<string, unknown>);
        const fact = /^\/v1\/experience\/facts\/([0-9a-f-]{36})(\/source)?$/.exec(url);
        if (url === '/v1/auth/me') {
          send(200, { userId: USER, audience: 'web', stepUpFresh: false, linkPending: false });
        } else if (url === '/v1/experience' && req.method === 'GET') {
          send(200, {
            items: items.map((i) => ({
              ...i,
              kind: 'role',
              origin: 'resume',
              employer: 'Acme',
              location: null,
              employmentType: null,
              start: { date: '2021-03-01', precision: 'month' },
              end: null,
              isCurrent: true,
              facts: facts.filter((f) => f.itemId === i.id).map(full),
            })),
            otherFacts: facts.filter((f) => f.itemId === null).map(full),
            projects: [],
            skills: [],
            latestImportId: null,
          });
        } else if (url === '/v1/experience/items' && req.method === 'POST') {
          bodies.push(body);
          if (typeof body.title !== 'string' || body.title === '') {
            send(400, {
              error: {
                code: 'invalid_request',
                message: 'x',
                traceId: 't',
                details: [{ path: 'body.title', code: 'too_small' }],
              },
            });
            return;
          }
          items.push({ id: ITEM.replace('a1', 'b2'), title: body.title });
          send(200, {});
        } else if (url === '/v1/experience/facts' && req.method === 'POST') {
          bodies.push(body);
          facts.push({
            id: FACT.replace('a1', 'c3'),
            itemId: (body.itemId as string | null) ?? null,
            text: String(body.text),
            verified: false,
            neverUse: false,
            isNew: false,
            userEdited: false,
            origin: 'user',
            hasSource: false,
          });
          send(200, {});
        } else if (fact !== null && fact[2] !== undefined) {
          send(200, {
            status: 'available',
            importId: ITEM,
            before: 'Worked on ',
            quote: 'the billing service',
            after: ' for two years.',
          });
        } else if (fact !== null && req.method === 'PATCH') {
          bodies.push(body);
          facts = facts.map((f) =>
            f.id === fact[1] ? { ...f, ...body, userEdited: 'text' in body } : f,
          );
          send(200, {});
        } else if (fact !== null && req.method === 'DELETE') {
          bodies.push({ deleted: fact[1] });
          facts = facts.filter((f) => f.id !== fact[1]);
          send(200, { deleted: true });
        } else if (url === '/v1/files/uploads' && req.method === 'POST') {
          bodies.push(body);
          send(200, {
            fileId: UPLOADED,
            uploadUrl: `${apiBase}/put`,
            uploadHeaders: {},
            expiresInSeconds: 300,
          });
        } else if (url === '/put' && req.method === 'PUT') {
          bodies.push({ put: raw.length });
          send(200, {});
        } else if (url === `/v1/files/${UPLOADED}/complete`) {
          send(200, { fileId: UPLOADED, status: 'pending' });
        } else if (url === `/v1/files/${UPLOADED}` && req.method === 'GET') {
          filePolls += 1; // the scan finishes on the second look
          send(200, {
            fileId: UPLOADED,
            status: filePolls < 2 ? 'pending' : 'clean',
            purpose: 'resume',
            sizeBytes: 12,
          });
        } else if (url === '/v1/experience/imports' && req.method === 'POST') {
          bodies.push(body);
          send(200, importView('queued'));
        } else if (url === `/v1/experience/imports/${IMPORT}` && req.method === 'GET') {
          importPolls += 1; // parsing first, then ready for review
          send(200, importView(importPolls < 2 ? 'parsing' : 'review'));
        } else {
          send(404, {});
        }
      });
    });
    await new Promise<void>((r) => api.listen(0, '127.0.0.1', r));
    const apiPort = (api.address() as { port: number }).port;
    apiBase = `http://127.0.0.1:${String(apiPort)}`;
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
  beforeEach(() => {
    bodies.length = 0;
    filePolls = 0;
    importPolls = 0;
    items = [{ id: ITEM, title: 'Backend engineer' }];
    facts = [
      {
        id: FACT,
        itemId: ITEM,
        text: 'Built the billing service',
        verified: false,
        neverUse: false,
        isNew: true,
        userEdited: false,
        origin: 'resume',
        hasSource: true,
      },
    ];
  });

  const axe = async (page: Page) =>
    (
      await new AxeBuilder({ page: await settled(page) })
        .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
        .analyze()
    ).violations.map((v) => `${v.id}: ${v.help} ${JSON.stringify(v.nodes.map((n) => n.target))}`);
  const signedIn = () =>
    browser.newContext({
      extraHTTPHeaders: { cookie: '__Host-ap_session=good; __Host-ap_csrf=tok' },
    });

  it('reviews a new fact: source, verify, never use, edit, remove, with axe on each state', async () => {
    const context = await signedIn();
    const page = await context.newPage();
    await page.goto(`${webBase}/experience`);
    await page.getByRole('heading', { level: 1, name: 'Experience' }).waitFor();
    await page.getByText('1 fact needs your review').waitFor();
    expect(await axe(page)).toEqual([]);

    await page.getByRole('link', { name: /Show source/ }).click();
    await page.locator('mark', { hasText: 'the billing service' }).waitFor();
    expect(await axe(page)).toEqual([]);

    await page.getByRole('button', { name: /^Verify: Built the billing service/ }).click();
    await page.getByText('Marked as verified.').waitFor();
    expect(bodies.at(-1)).toEqual({ verified: true });

    await page.getByRole('button', { name: /^Never use: Built the billing service/ }).click();
    await page.getByText('Autopilot will never use this fact.').waitFor();
    expect(bodies.at(-1)).toEqual({ neverUse: true });

    await page.getByText('Edit or remove', { exact: true }).first().click();
    await page.locator(`#fact-${FACT}`).fill('Built and ran the billing service');
    await page.getByRole('button', { name: 'Save fact' }).click();
    await page.getByText('Fact saved.').waitFor();
    expect(bodies.at(-1)).toEqual({ text: 'Built and ran the billing service' });
    expect(await axe(page)).toEqual([]);

    await page.getByText('Edit or remove', { exact: true }).first().click();
    await page.getByRole('button', { name: /^Remove fact:/ }).click();
    await page.getByText('Fact removed.').waitFor();
    expect(bodies.at(-1)).toEqual({ deleted: FACT });
    await context.close();
  });

  it('adds a role with the error beside the field, then a fact, by keyboard', async () => {
    const context = await signedIn();
    const page = await context.newPage();
    await page.goto(`${webBase}/experience`);
    await page.getByRole('heading', { level: 2, name: 'Add a role or school' }).waitFor();

    await page.locator('#new-item-title').focus();
    await page.keyboard.press('Enter');
    await page.locator('#new-item-title-err').waitFor();
    expect(await page.locator('#new-item-title').getAttribute('aria-invalid')).toBe('true');
    expect(await axe(page)).toEqual([]);

    await page.locator('#new-item-title').fill('Staff engineer');
    await page.locator('#new-item-start').fill('2024-02');
    await page.keyboard.press('Enter');
    await page.getByText('Added.').waitFor();
    expect(bodies.at(-1)).toMatchObject({
      title: 'Staff engineer',
      start: { date: '2024-02-01', precision: 'month' },
    });

    await page.locator('#new-fact-other').fill('Led the migration to Postgres');
    await page.getByRole('button', { name: 'Add fact' }).last().click();
    await page.getByText('Fact added.').waitFor();
    expect(bodies.at(-1)).toEqual({ itemId: null, text: 'Led the migration to Postgres' });
    await page
      .getByRole('region', { name: 'Other facts' })
      .getByText('Led the migration to Postgres', { exact: true })
      .first()
      .waitFor();
    expect(await axe(page)).toEqual([]);
    await context.close();
  });

  it('imports a resume: upload, scan, progress, then the facts wait for review', async () => {
    const context = await signedIn();
    const page = await context.newPage();
    await page.goto(`${webBase}/experience`);
    await page.getByRole('heading', { level: 2, name: 'Import a resume' }).waitFor();
    expect(await axe(page)).toEqual([]);

    await page.getByLabel('Resume (PDF or Word, 4 MB or less)').setInputFiles({
      name: 'cv.pdf',
      mimeType: 'application/pdf',
      buffer: Buffer.from('%PDF-1.7 a resume'),
    });
    await page.getByRole('button', { name: 'Import resume' }).click();
    await page.getByText('Importing your resume.').waitFor();
    expect(bodies).toContainEqual({
      purpose: 'resume',
      filename: 'cv.pdf',
      contentType: 'application/pdf',
      sizeBytes: 17,
    });
    expect(bodies).toContainEqual({ fileId: UPLOADED });
    await page.getByRole('listitem').filter({ hasText: 'Finding roles and facts (now)' }).waitFor();
    expect(await axe(page)).toEqual([]);

    await page.getByRole('link', { name: 'Check again' }).click();
    await page.getByText('Your resume was imported.').waitFor();
    await page.getByText('2 new facts added, 1 matched facts you already had.').waitFor();
    expect(await axe(page)).toEqual([]);
    await context.close();
  });

  it('refuses a file type the policy does not take, before anything is uploaded', async () => {
    const context = await signedIn();
    const page = await context.newPage();
    await page.goto(`${webBase}/experience`);
    await page.getByLabel('Resume (PDF or Word, 4 MB or less)').setInputFiles({
      name: 'cv.txt',
      mimeType: 'text/plain',
      buffer: Buffer.from('plain'),
    });
    await page.getByRole('button', { name: 'Import resume' }).click();
    await page.getByText('Choose a PDF or a Word (.docx) file of 4 MB or less.').waitFor();
    expect(bodies).toEqual([]);
    expect(await axe(page)).toEqual([]);
    await context.close();
  });
});

describe('settings security (T-723)', () => {
  const USER = '0190f000-0000-7000-8000-0000000000b1';
  const DEVICE = '0190f000-0000-7000-8000-0000000000b2';
  let api: Server;
  let web: ChildProcess;
  let webBase = '';
  let sessions: { id: string; current: boolean }[] = [];
  let devices: string[] = [];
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
        send(200, { userId: USER, audience: 'web', stepUpFresh: false, linkPending: false });
      } else if (url === '/v1/auth/sessions' && req.method === 'GET') {
        send(200, {
          items: sessions.map((s) => ({
            id: s.id,
            current: s.current,
            createdAt: '2026-12-19T00:00:00.000Z',
            lastActiveAt: '2026-12-19T01:00:00.000Z',
            authMethod: 'passkey',
            device: s.current ? 'Chrome on macOS' : 'Safari on iPhone',
            ipPrefix: '203.0.113.0/24',
          })),
        });
      } else if (url === '/v1/auth/devices' && req.method === 'GET') {
        send(200, {
          items: devices.map((id) => ({
            pairingId: id,
            deviceLabel: 'Chrome extension',
            pairedAt: '2026-12-18T00:00:00.000Z',
            lastRefreshAt: '2026-12-19T00:00:00.000Z',
          })),
        });
      } else if (url === '/v1/auth/sessions/revoke-others' && req.method === 'POST') {
        if (!(req.headers.cookie ?? '').includes('__Host-ap_stepup=ok')) {
          send(403, {
            error: {
              code: 'step_up_required',
              message: 'Recent authentication required',
              traceId: 't',
            },
          });
        } else {
          sessions = sessions.filter((s) => s.current);
          send(200, { revoked: 1 });
        }
      } else if (url === '/v1/auth/step-up/challenge' && req.method === 'POST') {
        send(200, { challengeId: 'challenge-1' });
      } else if (url === '/v1/auth/step-up/verify' && req.method === 'POST') {
        res.setHeader('set-cookie', '__Host-ap_stepup=ok; Path=/; Secure; HttpOnly; Max-Age=300');
        send(200, { method: 'totp' });
      } else if (url.startsWith('/v1/auth/sessions/') && req.method === 'DELETE') {
        sessions = sessions.filter((s) => url !== `/v1/auth/sessions/${s.id}`);
        send(200, { ok: true });
      } else if (url.startsWith('/v1/auth/devices/') && req.method === 'DELETE') {
        devices = [];
        send(200, { ok: true });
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
    sessions = [
      { id: 'sess-current', current: true },
      { id: 'sess-other', current: false },
    ];
    devices = [DEVICE];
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
      await new AxeBuilder({ page })
        .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
        .analyze()
    ).violations.map((v) => `${v.id}: ${v.help}`);

  it('lists sessions and paired devices, marks this session, and has no axe violations', async () => {
    const context = await signedIn();
    const page = await context.newPage();
    await page.goto(`${webBase}/settings/security`);
    await page.getByRole('heading', { name: 'Where you are signed in' }).waitFor();
    expect(await page.getByText('This session', { exact: true }).count()).toBe(1);
    expect(await page.getByText('Safari on iPhone').count()).toBe(1);
    expect(await page.getByText('Chrome extension').count()).toBe(1);
    expect(await page.getByRole('button', { name: 'Sign out this session' }).count()).toBe(1);
    expect(await axe(page)).toEqual([]);
    await context.close();
  });

  it('signs out one other session and removes a device', async () => {
    const context = await signedIn();
    const page = await context.newPage();
    await page.goto(`${webBase}/settings/security`);
    await page.getByRole('button', { name: 'Sign out this session' }).click();
    await page.locator('main').getByRole('status').waitFor();
    expect(calls).toContain('DELETE /v1/auth/sessions/sess-other');
    await page.getByRole('button', { name: 'Remove this device' }).click();
    await page.getByText('That device can no longer use your account.').waitFor();
    expect(calls).toContain(`DELETE /v1/auth/devices/${DEVICE}`);
    await context.close();
  });

  it('asks for step-up when the API does, then resumes signing out the other sessions', async () => {
    const context = await signedIn();
    const page = await context.newPage();
    await page.goto(`${webBase}/settings/security`);
    await page.getByRole('button', { name: 'Sign out all other sessions' }).click();
    await page.getByRole('heading', { name: 'Confirm it is you' }).waitFor();
    expect(await axe(page)).toEqual([]);
    await page.getByRole('button', { name: 'Send me a code' }).click();
    await page.getByLabel(/Code from your authenticator app/).fill('123456');
    await page.getByRole('button', { name: /Confirm and sign out other sessions/ }).click();
    await page.getByText('Every other session is signed out.').waitFor();
    expect(sessions).toEqual([{ id: 'sess-current', current: true }]);
    await context.close();
  });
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
        send(200, { userId: USER, audience: 'web', stepUpFresh: false, linkPending: false });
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
      await new AxeBuilder({ page })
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

describe('settings data (T-723)', () => {
  const USER = '0190f000-0000-7000-8000-0000000000e1';
  const EXPORT_ID = '0190f000-0000-7000-8000-0000000000e2';
  let api: Server;
  let web: ChildProcess;
  let webBase = '';
  let exp: { status: string } | null = null;
  let deletion: { status: string; scheduledFor: string | null } = {
    status: 'none',
    scheduledFor: null,
  };
  const calls: string[] = [];
  const bodies: unknown[] = [];

  beforeAll(async () => {
    api = createHttpServer((req, res) => {
      res.setHeader('content-type', 'application/json');
      const url = req.url ?? '';
      const send = (status: number, v: unknown) => {
        res.statusCode = status;
        res.end(JSON.stringify(v));
      };
      const stepped = (req.headers.cookie ?? '').includes('__Host-ap_stepup=ok');
      const needStepUp = () => {
        send(403, {
          error: {
            code: 'step_up_required',
            message: 'Recent authentication required',
            traceId: 't',
          },
        });
      };
      calls.push(`${req.method ?? ''} ${url}`);
      if (url === '/v1/auth/me') {
        send(200, { userId: USER, audience: 'web', stepUpFresh: false, linkPending: false });
      } else if (url === '/v1/privacy/deletion' && req.method === 'GET') {
        send(200, {
          ...deletion,
          requestedAt: deletion.status === 'none' ? null : '2026-12-20T00:00:00.000Z',
        });
      } else if (url === '/v1/privacy/exports/latest') {
        send(200, {
          export:
            exp === null
              ? null
              : {
                  exportId: EXPORT_ID,
                  status: exp.status,
                  requestedAt: '2026-12-20T00:00:00.000Z',
                  expiresAt: exp.status === 'ready' ? '2026-12-23T00:00:00.000Z' : null,
                },
        });
      } else if (url === '/v1/privacy/exports' && req.method === 'POST') {
        if (!stepped) {
          needStepUp();
          return;
        }
        exp = { status: 'queued' };
        send(200, {
          exportId: EXPORT_ID,
          status: 'queued',
          requestedAt: '2026-12-20T00:00:00.000Z',
          expiresAt: null,
        });
      } else if (url === `/v1/privacy/exports/${EXPORT_ID}/download` && req.method === 'POST') {
        if (!stepped) {
          needStepUp();
          return;
        }
        send(200, {
          url: 'https://exports.s3.amazonaws.com/archive.zip?sig=1',
          expiresAt: '2026-12-20T01:00:00.000Z',
        });
      } else if (url === '/v1/privacy/deletion' && req.method === 'POST') {
        let raw = '';
        req.on('data', (c: Buffer) => (raw += c.toString()));
        req.on('end', () => {
          if (!stepped) {
            needStepUp();
            return;
          }
          bodies.push(JSON.parse(raw) as unknown);
          deletion = { status: 'scheduled', scheduledFor: '2026-12-27T00:00:00.000Z' };
          send(200, { ...deletion, requestedAt: '2026-12-20T00:00:00.000Z' });
        });
      } else if (url === '/v1/privacy/deletion' && req.method === 'DELETE') {
        if (!stepped) {
          needStepUp();
          return;
        }
        deletion = { status: 'cancelled', scheduledFor: null };
        send(200, { ...deletion, requestedAt: '2026-12-20T00:00:00.000Z' });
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
    exp = null;
    deletion = { status: 'none', scheduledFor: null };
    calls.length = 0;
    bodies.length = 0;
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
      await new AxeBuilder({ page })
        .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
        .analyze()
    ).violations.map((v) => `${v.id}: ${v.help}`);
  const confirmIt = async (page: Page, button: RegExp) => {
    await page.getByRole('heading', { name: 'Confirm it is you' }).waitFor();
    await page.getByRole('button', { name: 'Send me a code' }).click();
    await page.getByLabel(/Code from your authenticator app/).fill('123456');
    await page.getByRole('button', { name: button }).click();
  };

  it('requests an export through step-up, then shows it is on its way', async () => {
    const context = await signedIn();
    const page = await context.newPage();
    await page.goto(`${webBase}/settings/data`);
    await page.getByRole('heading', { name: 'Export your data' }).waitFor();
    expect(await axe(page)).toEqual([]);
    await page.getByRole('button', { name: 'Request an export' }).click();
    await confirmIt(page, /Confirm and request my export/);
    await page.getByText('We are preparing your export.').waitFor();
    expect(await page.getByText('Waiting to start').count()).toBe(1);
    expect(await page.getByRole('button', { name: 'Request an export' }).count()).toBe(0);
    await context.close();
  });

  it('downloads a ready export through step-up', async () => {
    exp = { status: 'ready' };
    const context = await signedIn();
    const page = await context.newPage();
    await page.route('https://exports.s3.amazonaws.com/**', (r) =>
      r.fulfill({ status: 200, contentType: 'text/html', body: '<h1>archive</h1>' }),
    );
    await page.goto(`${webBase}/settings/data`);
    await page.getByRole('button', { name: 'Download my export' }).click();
    await confirmIt(page, /Confirm and download/);
    await page.waitForURL('https://exports.s3.amazonaws.com/**');
    await context.close();
  });

  it('schedules deletion with the typed word, shows the date and a cancel, and cancels', async () => {
    const context = await signedIn();
    const page = await context.newPage();
    await page.goto(`${webBase}/settings/data`);
    await page.getByLabel(/Type DELETE to confirm/).fill('DELETE');
    await page.getByRole('button', { name: 'Delete my account' }).click();
    await page.getByRole('heading', { name: 'Confirm it is you' }).waitFor();
    await page.getByRole('button', { name: 'Send me a code' }).click();
    await page.getByLabel(/Code from your authenticator app/).fill('123456');
    await page
      .locator('form', { hasText: 'Code from your authenticator app' })
      .getByLabel(/Type DELETE to confirm/)
      .fill('DELETE');
    await page.getByRole('button', { name: /Confirm and schedule deletion/ }).click();
    await page.getByText('Your account is scheduled for deletion.').first().waitFor();
    expect(await page.getByText(/Sun, 27 Dec 2026/).count()).toBeGreaterThan(0);
    expect(bodies).toEqual([{ confirm: 'DELETE' }]);
    expect(await axe(page)).toEqual([]);
    // The step-up just done is still fresh, so cancelling goes straight through.
    await page.getByRole('button', { name: 'Cancel deletion' }).click();
    await page.getByText('Deletion cancelled. Your account stays.').waitFor();
    await context.close();
  });

  it('does not schedule deletion without the typed word', async () => {
    const context = await signedIn();
    const page = await context.newPage();
    await page.goto(`${webBase}/settings/data`);
    await page.getByLabel(/Type DELETE to confirm/).fill('please');
    await page.getByRole('button', { name: 'Delete my account' }).click();
    await page.locator('main').getByRole('alert').waitFor();
    expect(calls.some((c) => c.startsWith('POST /v1/privacy/deletion'))).toBe(false);
    await context.close();
  });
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
        send(200, { userId: USER, audience: 'web', stepUpFresh: false, linkPending: false });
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
      await new AxeBuilder({ page })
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

describe('inbox (T-723)', () => {
  const USER = '0190f000-0000-7000-8000-0000000000f1';
  const EVENT = '0190f000-0000-7000-8000-0000000000f2';
  let api: Server;
  let web: ChildProcess;
  let webBase = '';
  let gmail = { status: 'not_connected', mode: null as string | null };
  let undone = false;
  const calls: string[] = [];
  const bodies: unknown[] = [];

  const view = () => ({
    connected: gmail.status === 'active',
    status: gmail.status,
    mode: gmail.mode,
    connectedAt: gmail.status === 'active' ? '2026-12-20T00:00:00.000Z' : null,
    lastSyncAt: null,
  });

  beforeAll(async () => {
    api = createHttpServer((req, res) => {
      res.setHeader('content-type', 'application/json');
      const url = req.url ?? '';
      const send = (status: number, v: unknown) => {
        res.statusCode = status;
        res.end(JSON.stringify(v));
      };
      calls.push(`${req.method ?? ''} ${url}`);
      let raw = '';
      req.on('data', (c: Buffer) => (raw += c.toString()));
      req.on('end', () => {
        const body = raw === '' ? undefined : (JSON.parse(raw) as unknown);
        if (body !== undefined) bodies.push(body);
        if (url === '/v1/auth/me') {
          send(200, { userId: USER, audience: 'web', stepUpFresh: false, linkPending: false });
        } else if (url === '/v1/inbox/gmail' && req.method === 'GET') {
          send(200, view());
        } else if (url === '/v1/inbox/gmail/connect' && req.method === 'POST') {
          send(200, { url: 'https://accounts.google.com/o/oauth2/v2/auth?state=abc' });
        } else if (url === '/v1/inbox/gmail/callback' && req.method === 'POST') {
          gmail = { status: 'active', mode: 'dry_run' };
          send(200, view());
        } else if (url === '/v1/inbox/gmail/mode' && req.method === 'PUT') {
          gmail.mode = (body as { mode: string }).mode;
          send(200, view());
        } else if (url.startsWith('/v1/inbox/gmail/activity?')) {
          send(200, {
            items: [
              {
                id: EVENT,
                senderDomain: 'acme.com',
                category: 'rejection',
                confidence: 0.97,
                method: 'rules',
                actionTaken: 'archive',
                dryRun: false,
                receivedAt: '2026-12-20T00:00:00.000Z',
                createdAt: '2026-12-20T00:00:00.000Z',
                undoneAt: undone ? '2026-12-20T00:05:00.000Z' : null,
                undoExpiresAt: '2099-01-01T00:00:00.000Z',
              },
            ],
          });
        } else if (url === `/v1/inbox/gmail/activity/${EVENT}/undo` && req.method === 'POST') {
          undone = true;
          send(200, { queued: true });
        } else if (url === '/v1/inbox/gmail' && req.method === 'DELETE') {
          gmail = { status: 'not_connected', mode: null };
          send(200, { disconnecting: true });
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
    gmail = { status: 'not_connected', mode: null };
    undone = false;
    calls.length = 0;
    bodies.length = 0;
  });
  afterAll(() => {
    web.kill();
    api.close();
  });

  // Real cookies, not a header: the callback answers with a redirect, and Chromium drops a custom
  // Cookie header when it follows one.
  const signedIn = async () => {
    const context = await browser.newContext();
    await context.addCookies([
      {
        name: '__Host-ap_session',
        value: 'good',
        domain: '127.0.0.1',
        path: '/',
        secure: true,
        httpOnly: true,
      },
      { name: '__Host-ap_csrf', value: 'tok', domain: '127.0.0.1', path: '/', secure: true },
    ]);
    return context;
  };
  const axe = async (page: Page) =>
    (
      await new AxeBuilder({ page })
        .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
        .analyze()
    ).violations.map((v) => `${v.id}: ${v.help}`);

  it('shows the disclosure before consent and sends the visitor to Google', async () => {
    const context = await signedIn();
    const page = await context.newPage();
    await page.route('https://accounts.google.com/**', (r) =>
      r.fulfill({ status: 200, contentType: 'text/html', body: '<p>google</p>' }),
    );
    await page.goto(`${webBase}/inbox`);
    await page
      .getByRole('heading', { name: 'Connect Gmail to sort your job-search email' })
      .waitFor();
    expect(await page.getByText(/never deletes, sends or forwards email/).count()).toBe(1);
    expect(await page.getByText(/Limited Use requirements/).count()).toBe(1);
    expect(await axe(page)).toEqual([]);
    await page.getByRole('button', { name: 'Continue to Google' }).click();
    await page.waitForURL('https://accounts.google.com/**');
    await context.close();
  });

  it('completes the connection from Google and starts in preview mode', async () => {
    const context = await signedIn();
    const page = await context.newPage();
    const landed = await page.goto(`${webBase}/inbox/callback?code=abc&state=st_1`);
    const redirect = await landed?.request().redirectedFrom()?.response();
    expect(redirect?.status()).toBe(303);
    expect(redirect?.headers()['cache-control']).toBe('no-store');
    expect(redirect?.headers()['referrer-policy']).not.toBe('unsafe-url');
    expect(redirect?.headers().location).toBe('/inbox?notice=connected');
    await page.getByText(/Gmail is connected/).waitFor();
    expect(bodies).toContainEqual({ code: 'abc', state: 'st_1' });
    expect(page.url()).not.toContain('code=');
    expect(await page.getByLabel(/Preview only/).isChecked()).toBe(true);
    expect(await axe(page)).toEqual([]);
    await context.close();
  });

  it('declined consent connects nothing', async () => {
    const context = await signedIn();
    const page = await context.newPage();
    await page.goto(`${webBase}/inbox/callback?error=access_denied`);
    await page.getByText('Gmail was not connected.').waitFor();
    expect(calls).not.toContain('POST /v1/inbox/gmail/callback');
    await context.close();
  });

  it('changes mode, undoes an action and disconnects', async () => {
    gmail = { status: 'active', mode: 'dry_run' };
    const context = await signedIn();
    const page = await context.newPage();
    await page.goto(`${webBase}/inbox`);
    await page.getByText('Sorted rejection from acme.com: archive').waitFor();
    await page.getByLabel(/Active: label/).check();
    await page.getByRole('button', { name: 'Save mode' }).click();
    await page.getByText('Mode saved.').waitFor();
    expect(bodies).toContainEqual({ mode: 'active' });
    await page.getByRole('button', { name: 'Undo' }).click();
    await page.getByText(/Undo queued/).waitFor();
    await page.getByText('Undone').waitFor();
    expect(await page.getByRole('button', { name: 'Undo' }).count()).toBe(0);
    expect(await axe(page)).toEqual([]);
    await page.getByRole('button', { name: 'Disconnect Gmail' }).click();
    await page.getByText(/Disconnecting\. Access is being revoked/).waitFor();
    expect(calls).toContain('DELETE /v1/inbox/gmail');
    await context.close();
  });
});

describe('agents (T-724)', () => {
  const USER = '0190f000-0000-7000-8000-0000000000d1';
  const PENDING = '0190f000-0000-7000-8000-0000000000d2';
  const APPROVED = '0190f000-0000-7000-8000-0000000000d3';
  const DONE = '0190f000-0000-7000-8000-0000000000d4';
  let api: Server;
  let web: ChildProcess;
  let webBase = '';
  let st = new Map<string, string>();
  let killed = false;
  let copyChannel = false;
  const calls: string[] = [];

  const view = (id: string, status: string, body: string) => ({
    id,
    agentType: 'outreach',
    kind: 'outreach_email',
    status,
    createdAt: '2026-12-20T00:00:00.000Z',
    expiresAt: status === 'pending_approval' ? '2099-01-01T00:00:00.000Z' : null,
    channel: 'mailto',
    recipientName: 'Pat Lee',
    recipientEmailMasked: 'p•••@acme.com',
    subject: 'Quick hello',
    body,
  });

  beforeAll(async () => {
    api = createHttpServer((req, res) => {
      res.setHeader('content-type', 'application/json');
      const url = req.url ?? '';
      const send = (code: number, v: unknown) => {
        res.statusCode = code;
        res.end(JSON.stringify(v));
      };
      const stepped = (req.headers.cookie ?? '').includes('__Host-ap_stepup=ok');
      calls.push(`${req.method ?? ''} ${url}`);
      const m = /^\/v1\/agents\/actions\/([0-9a-f-]{36})\/(approve|reject|execute)$/.exec(url);
      if (url === '/v1/auth/me') {
        send(200, { userId: USER, audience: 'web', stepUpFresh: false, linkPending: false });
      } else if (url.startsWith('/v1/agents/actions?')) {
        send(200, {
          items: [
            view(PENDING, st.get(PENDING) ?? 'pending_approval', 'Hi Pat, I admire your team.'),
            view(APPROVED, st.get(APPROVED) ?? 'approved', 'Second draft.'),
            view(DONE, 'executed', 'Old draft.'),
          ],
          nextCursor: null,
        });
      } else if (m !== null && req.method === 'POST') {
        const id = m[1] ?? '';
        if (killed) {
          send(409, {
            error: {
              code: 'conflict',
              message: 'The action cannot be taken.',
              details: [{ path: '', code: 'kill_switch' }],
              traceId: 't',
            },
          });
        } else if (m[2] === 'approve') {
          if (!stepped) {
            send(403, {
              error: {
                code: 'step_up_required',
                message: 'Recent authentication required',
                traceId: 't',
              },
            });
            return;
          }
          st.set(id, 'approved');
          send(200, { id, status: 'approved' });
        } else if (m[2] === 'reject') {
          st.set(id, 'rejected');
          send(200, { id, status: 'rejected' });
        } else {
          send(200, {
            id,
            handoff: copyChannel
              ? { channel: 'copy', text: 'Hi Pat,\nCopy me.' }
              : { channel: 'mailto', url: 'mailto:pat@acme.com?subject=Quick%20hello&body=Hi' },
          });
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
    st = new Map();
    killed = false;
    copyChannel = false;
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
      await new AxeBuilder({ page })
        .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
        .analyze()
    ).violations.map((v) => `${v.id}: ${v.help}`);

  it('lists drafts by state and never acts without a click', async () => {
    const context = await signedIn();
    const page = await context.newPage();
    await page.goto(`${webBase}/agents`);
    await page.getByRole('heading', { name: 'Waiting for you' }).waitFor();
    expect(await page.getByText('Hi Pat, I admire your team.').count()).toBe(1);
    expect(await page.getByText('Old draft.').count()).toBe(1);
    expect(await page.getByRole('link', { name: 'Manage your contacts' }).count()).toBe(1);
    expect(calls.some((c) => c.startsWith('POST '))).toBe(false);
    expect(await axe(page)).toEqual([]);
    await context.close();
  });

  it('approves one draft after a step-up, and nothing else changes', async () => {
    const context = await signedIn();
    const page = await context.newPage();
    await page.goto(`${webBase}/agents`);
    await page.getByRole('button', { name: 'Approve this draft' }).click();
    await page.getByRole('heading', { name: 'Confirm it is you' }).waitFor();
    await page.getByRole('button', { name: 'Send me a code' }).click();
    await page.getByLabel(/Code from your authenticator app/).fill('123456');
    await page.getByRole('button', { name: 'Confirm and approve' }).click();
    await page.getByText(/Approved\. Nothing was sent/).waitFor();
    expect(calls).toContain(`POST /v1/agents/actions/${PENDING}/approve`);
    expect(calls.filter((c) => c.endsWith('/execute') || c.endsWith('/reject'))).toEqual([]);
    await context.close();
  });

  it('rejects a draft', async () => {
    const context = await signedIn();
    const page = await context.newPage();
    await page.goto(`${webBase}/agents`);
    await page.getByRole('button', { name: 'Reject' }).click();
    await page.getByText(/Rejected\. The draft was discarded/).waitFor();
    expect(calls).toContain(`POST /v1/agents/actions/${PENDING}/reject`);
    await context.close();
  });

  it('hands an approved draft back as a mailto link, or as text to copy', async () => {
    const context = await signedIn();
    const page = await context.newPage();
    await page.goto(`${webBase}/agents`);
    await page.getByRole('button', { name: 'Get my message' }).click();
    const link = page.getByRole('link', { name: 'Open in my email app' });
    await link.waitFor();
    expect(await link.getAttribute('href')).toMatch(/^mailto:/);
    expect(page.url()).not.toContain('pat@acme.com');
    copyChannel = true;
    await page.reload();
    await page.getByRole('button', { name: 'Get my message' }).click();
    await page.getByLabel('Copy this text').waitFor();
    expect(await page.getByLabel('Copy this text').inputValue()).toBe('Hi Pat,\nCopy me.');
    await context.close();
  });

  it('says why when the API refuses, in plain words', async () => {
    killed = true;
    const context = await signedIn();
    const page = await context.newPage();
    await page.goto(`${webBase}/agents`);
    await page.getByRole('button', { name: 'Reject' }).click();
    await page.getByText(/Agents are switched off for now/).waitFor();
    await page.getByRole('button', { name: 'Get my message' }).click();
    await page
      .getByText(/Agents are switched off for now/)
      .first()
      .waitFor();
    await context.close();
  });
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
          json(200, { userId: USER, audience: 'web', stepUpFresh: false, linkPending: false });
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
  const axe = async (page: Page) =>
    (await new AxeBuilder({ page }).withTags(AXE_TAGS).analyze()).violations.map(
      (v) => `${v.id}: ${v.help}`,
    );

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

describe('onboarding stepper (T-720)', () => {
  const STEPS = [
    { id: 'titles', label: 'Choose your titles', skippable: false },
    { id: 'profile', label: 'Create your profile', skippable: false },
    { id: 'title_pack', label: 'Role questions', skippable: true },
  ] as const;
  let api: Server;
  let web: ChildProcess;
  let webBase = '';
  let done = new Map<string, 'done' | 'skipped'>();
  let refuse = false;
  const view = () => {
    const current = STEPS.find((s) => !done.has(s.id));
    return {
      steps: STEPS.map((s) => ({
        ...s,
        status: done.get(s.id) ?? (s === current ? 'current' : 'upcoming'),
      })),
      currentStep: current?.id ?? null,
      complete: current === undefined,
    };
  };

  beforeAll(async () => {
    api = createHttpServer((req, res) => {
      res.setHeader('content-type', 'application/json');
      const url = req.url ?? '';
      const send = (status: number, v: unknown) => {
        res.statusCode = status;
        res.end(JSON.stringify(v));
      };
      const step = /^\/v1\/onboarding\/steps\/([a-z_]+)$/.exec(url)?.[1];
      if (url === '/v1/auth/me') {
        send(200, {
          userId: '0190f000-0000-7000-8000-0000000000a1',
          audience: 'web',
          stepUpFresh: false,
          linkPending: false,
        });
      } else if (url === '/v1/onboarding') {
        send(200, view());
      } else if (step !== undefined && req.method === 'POST') {
        let raw = '';
        req.on('data', (c: Buffer) => (raw += c.toString()));
        req.on('end', () => {
          if (refuse) {
            send(400, {
              error: { code: 'invalid_request', message: 'x', traceId: 't', details: [] },
            });
            return;
          }
          const outcome = (JSON.parse(raw) as { outcome: 'done' | 'skipped' }).outcome;
          if (STEPS.some((x) => x.id === step)) done.set(step, outcome);
          send(200, view());
        });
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
  afterAll(() => {
    web.kill();
    api.close();
  });
  beforeEach(() => {
    done = new Map();
    refuse = false;
  });

  const signedIn = () =>
    browser.newContext({
      extraHTTPHeaders: { cookie: '__Host-ap_session=good; __Host-ap_csrf=tok' },
    });
  const axe = async (page: Page) => {
    await page.waitForFunction(() => document.title.trim().length > 0);
    return (
      await new AxeBuilder({ page })
        .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
        .analyze()
    ).violations.map((v) => `${v.id}: ${v.help}`);
  };

  it('records a step in place, moves to the next one and keeps the page, with no axe violations', async () => {
    const context = await signedIn();
    const page = await context.newPage();
    await page.goto(`${webBase}/onboarding`);
    await page.getByRole('heading', { level: 1, name: 'Get started' }).waitFor();
    expect(await page.getByRole('button', { name: 'Skip for now' }).count()).toBe(0);
    expect(await axe(page)).toEqual([]);

    await page.getByRole('button', { name: 'I have finished this step' }).click();
    await page.getByRole('status').filter({ hasText: '1 of 3 steps finished.' }).waitFor();
    expect(page.url()).toBe(`${webBase}/onboarding`);
    expect(await page.locator('li[aria-current="step"]').innerText()).toContain(
      'Create your profile',
    );
    expect(Object.fromEntries(done)).toEqual({ titles: 'done' });
    expect(await axe(page)).toEqual([]);
    await context.close();
  });

  it('skips a skippable step, and shows the refusal beside the step without leaving the page', async () => {
    done = new Map([
      ['titles', 'done'],
      ['profile', 'done'],
    ]);
    const context = await signedIn();
    const page = await context.newPage();
    await page.goto(`${webBase}/onboarding`);
    await page.getByRole('heading', { level: 1, name: 'Get started' }).waitFor();
    refuse = true;
    await page.getByRole('button', { name: 'Skip for now' }).click();
    await page
      .getByText('That step cannot be completed yet. Finish the work for it first, then confirm.')
      .first()
      .waitFor();
    expect(page.url()).toBe(`${webBase}/onboarding`);
    expect(await axe(page)).toEqual([]);
    refuse = false;
    await page.getByRole('button', { name: 'Skip for now' }).click();
    await page.waitForURL(`${webBase}/`);
    expect(done.get('title_pack')).toBe('skipped');
    await context.close();
  });
});
