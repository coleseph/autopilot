/**
 * Notification settings in a browser (T-717 part 4). The app runs against a small stand-in API
 * that keeps preferences and push subscriptions in memory, using the real contract schemas, so the
 * toggles can be saved and read back across a reload. PushManager, the service worker and the
 * permission are stubbed in the page: no real push service is contacted. The app is built into its
 * own directory so this file can run beside the other web e2e files.
 */
import AxeBuilder from '@axe-core/playwright';
import {
  PushSubscribeBody,
  SetNotificationPrefsBody,
  resolveNotificationPrefs,
  storedNotificationPrefs,
} from '@autopilot/contracts';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { rmSync } from 'node:fs';
import { createServer as createHttp, type IncomingMessage, type ServerResponse } from 'node:http';
import { createServer as createNet } from 'node:net';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

const CWD = fileURLToPath(new URL('..', import.meta.url));
const DIST = '.next-notify-e2e';
const COOKIE = '__Host-ap_s=e2e';
// Fixed filler as unpadded base64url, so no key-shaped literal sits in the repository.
const filler = (bytes: number): string =>
  btoa(String.fromCharCode(...new Uint8Array(bytes).fill(9)))
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replaceAll('=', '');
const VAPID = filler(65);
const ENDPOINT = 'https://fcm.googleapis.com/fcm/send/e2e-device';

let web: ChildProcess;
let api: ReturnType<typeof createHttp>;
let browser: Browser;
let base = '';
const store = {
  notificationPrefs: null as unknown,
  quietHours: null as unknown,
  timezone: null as string | null,
  vapid: VAPID as string | null,
  pushes: [] as string[],
};

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const s = createNet();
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

async function readJson(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  for await (const c of req) chunks.push(c as Buffer);
  return chunks.length === 0 ? undefined : JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

function send(res: ServerResponse, status: number, body: unknown): true {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(body));
  return true;
}

/** Just enough of the API for this page; it refuses a request without the session cookie or CSRF token. */
async function handle(req: IncomingMessage, res: ServerResponse): Promise<true> {
  const url = new URL(req.url ?? '/', 'http://x');
  if (!(req.headers.cookie ?? '').includes(COOKIE))
    return send(res, 401, { error: { code: 'unauthenticated', message: 'no' } });
  const view = () =>
    resolveNotificationPrefs({
      notificationPrefs: store.notificationPrefs,
      quietHours: store.quietHours,
      timezone: store.timezone,
    });
  if (req.method === 'GET' && url.pathname === '/v1/notifications/prefs')
    return send(res, 200, view());
  if (req.method === 'GET' && url.pathname === '/v1/notifications/vapid-public-key') {
    return send(res, 200, { publicKey: store.vapid });
  }
  if (req.headers['x-csrf-token'] !== 'csrf-e2e')
    return send(res, 403, { error: { code: 'forbidden', message: 'csrf' } });
  const body = await readJson(req);
  if (req.method === 'PUT' && url.pathname === '/v1/notifications/prefs') {
    const parsed = SetNotificationPrefsBody.safeParse(body);
    if (!parsed.success)
      return send(res, 400, { error: { code: 'invalid_request', message: 'bad' } });
    store.notificationPrefs = storedNotificationPrefs(parsed.data);
    store.quietHours = parsed.data.quiet;
    store.timezone = parsed.data.timezone;
    return send(res, 200, view());
  }
  if (req.method === 'POST' && url.pathname === '/v1/notifications/push') {
    const parsed = PushSubscribeBody.safeParse(body);
    if (!parsed.success)
      return send(res, 400, { error: { code: 'invalid_request', message: 'bad' } });
    store.pushes = [
      ...store.pushes.filter((e) => e !== parsed.data.endpoint),
      parsed.data.endpoint,
    ];
    return send(res, 200, { id: '0190a0a0-0000-7000-8000-000000000001' });
  }
  if (req.method === 'POST' && url.pathname === '/v1/notifications/push/remove') {
    const endpoint = (body as { endpoint?: string } | undefined)?.endpoint ?? '';
    const removed = store.pushes.includes(endpoint);
    store.pushes = store.pushes.filter((e) => e !== endpoint);
    return send(res, 200, { removed });
  }
  return send(res, 404, { error: { code: 'not_found', message: 'no' } });
}

beforeAll(async () => {
  const apiPort = await freePort();
  api = createHttp((req, res) => {
    handle(req, res).catch(() => {
      send(res, 500, { error: { code: 'internal', message: 'x' } });
    });
  });
  await new Promise<void>((r) => api.listen(apiPort, '127.0.0.1', r));
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    NODE_ENV: 'production',
    NEXT_TELEMETRY_DISABLED: '1',
    NEXT_DIST_DIR: DIST,
  };
  rmSync(join(CWD, DIST), { recursive: true, force: true });
  const build = spawnSync('pnpm', ['exec', 'next', 'build', '--webpack'], {
    cwd: CWD,
    env: { ...env, AUTOPILOT_E2E_BUILD: '1' },
    stdio: 'inherit',
  });
  if (build.status !== 0) throw new Error('next build failed');
  const port = await freePort();
  base = `http://127.0.0.1:${String(port)}`;
  web = spawn('pnpm', ['exec', 'next', 'start', '-p', String(port), '-H', '127.0.0.1'], {
    cwd: CWD,
    env: {
      ...env,
      AUTOPILOT_E2E_SESSION: '1',
      AUTOPILOT_ENV: 'test',
      API_INTERNAL_ORIGIN: `http://127.0.0.1:${String(apiPort)}`,
    },
    stdio: 'ignore',
  });
  await waitFor(base);
  browser = await chromium.launch();
}, 240_000);

afterAll(async () => {
  await browser.close();
  web.kill();
  api.close();
  rmSync(join(CWD, DIST), { recursive: true, force: true });
});

beforeEach(() => {
  store.notificationPrefs = null;
  store.quietHours = null;
  store.timezone = null;
  store.vapid = VAPID;
  store.pushes = [];
});

async function signedIn(): Promise<{ context: BrowserContext; page: Page }> {
  const context = await browser.newContext({ timezoneId: 'America/Chicago' });
  await context.addCookies([
    { name: '__Host-ap_s', value: 'e2e', domain: '127.0.0.1', path: '/', secure: true },
    { name: '__Host-ap_csrf', value: 'csrf-e2e', domain: '127.0.0.1', path: '/', secure: true },
  ]);
  return { context, page: await context.newPage() };
}

/** A page where the permission prompt is granted and PushManager records what it is asked. */
const STUB = `
  (() => {
    let permission = window.__permission ?? 'default';
    Object.defineProperty(Notification, 'permission', { get: () => permission, configurable: true });
    Notification.requestPermission = async () => {
      permission = window.__grant === false ? 'denied' : 'granted';
      return permission;
    };
    let sub = null;
    const pushManager = {
      getSubscription: async () => sub,
      subscribe: async (opts) => {
        window.__subscribeOptions = { userVisibleOnly: opts.userVisibleOnly, keyLength: opts.applicationServerKey.length };
        sub = {
          endpoint: '${ENDPOINT}',
          toJSON: () => ({ endpoint: '${ENDPOINT}', keys: { p256dh: '${filler(65)}', auth: '${filler(16)}' } }),
          unsubscribe: async () => { sub = null; return true; },
        };
        return sub;
      },
    };
    const reg = { pushManager };
    const sw = {
      register: async (url, o) => { window.__registered = { url, scope: o.scope }; return reg; },
      getRegistration: async () => reg,
      ready: Promise.resolve(reg),
    };
    Object.defineProperty(navigator, 'serviceWorker', { value: sw, configurable: true });
    window.PushManager = window.PushManager ?? function PushManager() {};
  })();
`;

describe('notification settings', () => {
  it('saves toggles, quiet hours, digest hour and zone, and shows them after a reload', async () => {
    const { context, page } = await signedIn();
    await page.goto(`${base}/settings/notifications`);
    await page.getByRole('heading', { name: 'Notifications', level: 1 }).waitFor();
    // Defaults, and the zone defaults to the browser's.
    expect(await page.getByLabel('Needs you by email').isChecked()).toBe(true);
    expect(await page.getByLabel('Application updates by email').isChecked()).toBe(false);
    // The browser's zone is filled in after hydration, so wait for it.
    await expect.poll(() => page.getByLabel('Time zone').inputValue()).toBe('America/Chicago');
    // Account kinds are shown, locked on.
    const locked = page.getByLabel('Billing problems by email, always on');
    expect(await locked.isChecked()).toBe(true);
    expect(await locked.isDisabled()).toBe(true);

    await page.getByLabel('Application updates by email').check();
    await page.getByLabel('Needs you by push').uncheck();
    await page.getByLabel('Hold messages during quiet hours').uncheck();
    await page.getByLabel('Quiet hours start').fill('23:15');
    await page.getByLabel('Daily digest hour').selectOption('17');
    await page.getByLabel('Time zone').selectOption('Europe/Berlin');
    await page.getByRole('button', { name: 'Save notification settings' }).click();
    await page.getByText('Saved.').first().waitFor();

    await page.reload();
    expect(await page.getByLabel('Application updates by email').isChecked()).toBe(true);
    expect(await page.getByLabel('Needs you by push').isChecked()).toBe(false);
    expect(await page.getByLabel('Hold messages during quiet hours').isChecked()).toBe(false);
    expect(await page.getByLabel('Quiet hours start').inputValue()).toBe('23:15');
    expect(await page.getByLabel('Daily digest hour').inputValue()).toBe('17');
    expect(await page.getByLabel('Time zone').inputValue()).toBe('Europe/Berlin');
    // What was stored is the shape the delivery pipeline reads, with no account kinds in it.
    expect(store.notificationPrefs).toEqual({
      kinds: {
        needs_you: { email: true, push: false },
        interview: { email: true, push: true },
        status_change: { email: true, push: false },
        digest: { email: true, push: false },
        ready_on_computer: { email: false, push: true },
        new_matches: { email: true, push: true },
      },
      digestHour: 17,
    });
    await context.close();
  });

  it('turns push on with a stubbed PushManager and off again', async () => {
    const { context, page } = await signedIn();
    await page.addInitScript(STUB);
    await page.goto(`${base}/settings/notifications`);
    await page.getByText('Push is off for this browser.').waitFor();
    await page.getByRole('button', { name: 'Turn on for this browser' }).click();
    await page.getByText('Push is on for this browser.').waitFor();
    expect(store.pushes).toEqual([ENDPOINT]);
    expect(
      await page.evaluate(() => (window as unknown as { __registered: unknown }).__registered),
    ).toEqual({ url: '/sw.js', scope: '/' });
    expect(
      await page.evaluate(
        () => (window as unknown as { __subscribeOptions: unknown }).__subscribeOptions,
      ),
    ).toEqual({ userVisibleOnly: true, keyLength: 65 });
    await page.getByRole('button', { name: 'Turn off for this browser' }).click();
    await page.getByText('Push is off for this browser.').waitFor();
    expect(store.pushes).toEqual([]);
    await context.close();
  });

  it('says so when notifications are blocked in the browser, and offers no button', async () => {
    const { context, page } = await signedIn();
    await page.addInitScript("window.__permission = 'denied';");
    await page.addInitScript(STUB);
    await page.goto(`${base}/settings/notifications`);
    await page.getByText('Notifications blocked in browser settings.', { exact: false }).waitFor();
    expect(await page.getByRole('button', { name: 'Turn on for this browser' }).count()).toBe(0);
    await context.close();
  });

  it('shows the blocked message when the user declines the prompt', async () => {
    const { context, page } = await signedIn();
    await page.addInitScript('window.__grant = false;');
    await page.addInitScript(STUB);
    await page.goto(`${base}/settings/notifications`);
    await page.getByRole('button', { name: 'Turn on for this browser' }).click();
    await page.getByText('Notifications blocked in browser settings.', { exact: false }).waitFor();
    expect(store.pushes).toEqual([]);
    await context.close();
  });

  it('says push is not available when the deployment has no VAPID key', async () => {
    store.vapid = null;
    const { context, page } = await signedIn();
    await page.addInitScript(STUB);
    await page.goto(`${base}/settings/notifications`);
    await page.getByText('Push notifications are not available yet.').waitFor();
    await context.close();
  });

  it('has no axe violations (WCAG 2.2 AA)', async () => {
    const { context, page } = await signedIn();
    await page.addInitScript(STUB);
    await page.goto(`${base}/settings/notifications`);
    await page.getByText('Push is off for this browser.').waitFor();
    const results = await new AxeBuilder({ page })
      .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
      .analyze();
    expect(results.violations.map((v) => `${v.id}: ${v.help}`)).toEqual([]);
    await context.close();
  });

  it('is reachable from Settings', async () => {
    const { context, page } = await signedIn();
    await page.goto(`${base}/settings`);
    await page
      .getByRole('navigation', { name: 'Settings sections' })
      .getByRole('link', { name: 'Notifications' })
      .click();
    await page.getByRole('heading', { name: 'Notifications', level: 1 }).waitFor();
    await context.close();
  });
});

describe('installable web app (T-731)', () => {
  it('registers the real service worker under the production CSP with no violation', async () => {
    const { context, page } = await signedIn();
    const consoleErrors: string[] = [];
    page.on('console', (m) => {
      if (m.type() === 'error') consoleErrors.push(m.text());
    });
    await page.addInitScript(() => {
      (window as unknown as { __violations: string[] }).__violations = [];
      document.addEventListener('securitypolicyviolation', (e) => {
        (window as unknown as { __violations: string[] }).__violations.push(
          `${e.violatedDirective} ${e.blockedURI} ${e.sourceFile}:${e.lineNumber} ${e.sample}`,
        );
      });
    });
    const response = await page.goto(`${base}/settings/notifications`);
    const csp = response?.headers()['content-security-policy'] ?? '';
    expect(csp).toContain("worker-src 'self'");
    expect(csp).toContain("manifest-src 'self'");
    expect(csp).not.toContain('unsafe-inline');
    expect(csp).not.toContain('unsafe-eval');
    expect(
      await page.evaluate(() => (window as unknown as { __violations: string[] }).__violations),
    ).toEqual([]);
    const scope = await page.evaluate(async () => {
      const reg = await navigator.serviceWorker.register('/sw.js', { scope: '/' });
      await navigator.serviceWorker.ready;
      return reg.scope;
    });
    expect(scope).toBe(`${base}/`);
    expect(
      await page.evaluate(() => (window as unknown as { __violations: string[] }).__violations),
    ).toEqual([]);
    expect(consoleErrors.filter((t) => /Content Security Policy|CSP/i.test(t))).toEqual([]);
    await context.close();
  });

  it('serves a valid manifest and icons, and links the manifest from the page', async () => {
    const { context, page } = await signedIn();
    await page.goto(`${base}/settings/notifications`);
    const href = await page.locator('link[rel="manifest"]').getAttribute('href');
    expect(href).toBe('/manifest.webmanifest');
    const res = await page.request.get(`${base}/manifest.webmanifest`);
    expect(res.status()).toBe(200);
    const m = (await res.json()) as {
      name: string;
      start_url: string;
      display: string;
      theme_color: string;
      icons: { src: string; sizes: string; type: string; purpose?: string }[];
    };
    expect(m).toMatchObject({ name: 'Autopilot', start_url: '/', display: 'standalone' });
    expect(m.theme_color).toMatch(/^#[0-9a-f]{6}$/i);
    // Chromium installs from a 192 and a 512 icon.
    expect(m.icons.map((i) => i.sizes)).toEqual(expect.arrayContaining(['192x192', '512x512']));
    expect(m.icons.some((i) => i.purpose === 'maskable')).toBe(true);
    for (const icon of m.icons) {
      const r = await page.request.get(`${base}${icon.src}`);
      expect(r.status(), icon.src).toBe(200);
      expect(r.headers()['content-type']).toBe('image/png');
    }
    await context.close();
  });

  it('on an iPhone outside the Home Screen app, explains Add to Home Screen and offers no button', async () => {
    const context = await browser.newContext({
      userAgent:
        'Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Mobile/15E148 Safari/604.1',
      hasTouch: true,
      isMobile: true,
    });
    await context.addCookies([
      { name: '__Host-ap_s', value: 'e2e', domain: '127.0.0.1', path: '/', secure: true },
      { name: '__Host-ap_csrf', value: 'csrf-e2e', domain: '127.0.0.1', path: '/', secure: true },
    ]);
    const page = await context.newPage();
    await page.goto(`${base}/settings/notifications`);
    await page.getByText(/Add to Home Screen/).waitFor();
    expect(await page.getByRole('button', { name: 'Turn on for this browser' }).count()).toBe(0);
    await context.close();
  });
});
