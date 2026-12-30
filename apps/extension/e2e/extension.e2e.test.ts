/**
 * The built extension, unpacked in Chromium, against the fake ATS fixtures (T-408 §12, AC 1-3).
 * Everything stays on loopback: the fixture site, a fake API that serves the plan and a fake
 * files host that serves the resume. The extension fills; only the test, acting as the user,
 * presses Submit, and the extension then reports what it saw.
 */
import { createHash } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { greenhouse } from '@autopilot/ats-adapters';
import { currentSendApprovalText } from '@autopilot/contracts';
import type { FillPlan, FormSchema } from '@autopilot/ats-core';
import { startFixtureServer, type FixtureServer } from '@autopilot/fixtures-ats';
import { chromium, type BrowserContext, type Worker } from 'playwright';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { buildExtension } from '../scripts/build.js';

const APP_ID = '0190a0b0-0000-7000-8000-00000000a001';
const FILE_ID = '0190a0b0-0000-7000-8000-00000000f001';
const READY_OK = '0190a0b0-0000-7000-8000-00000000b001';
const READY_ELSEWHERE = '0190a0b0-0000-7000-8000-00000000b002';
const ACCESS = 'e2e-access-token';
const RESUME = new TextEncoder().encode('%PDF-1.4 autopilot extension e2e resume');
const VALUES: Record<string, string> = {
  first_name: 'Ada',
  last_name: 'Lovelace',
  email: 'ada@example.com',
};

function must<T>(v: T | null | undefined, what: string): T {
  if (v === null || v === undefined) throw new Error(`missing ${what}`);
  return v;
}

interface Hit {
  readonly method: string;
  readonly path: string;
  readonly auth: string | undefined;
  readonly body: unknown;
}

async function listen(
  handler: (req: IncomingMessage, body: string, res: ServerResponse) => void,
): Promise<{ server: Server; origin: string }> {
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      handler(req, Buffer.concat(chunks).toString('utf8'), res);
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address() as AddressInfo;
  return { server, origin: `http://127.0.0.1:${String(port)}` };
}

const close = (s: Server) =>
  new Promise<void>((r) => {
    s.close(() => {
      r();
    });
  });

/** The plan T-404/T-405 would serve for the fixture's `minimal` variant. */
function planFor(schema: FormSchema): FillPlan {
  const base = { sensitivity: 'S1', source: 'account', factIds: [] } as const;
  return {
    version: 1,
    ats: 'greenhouse',
    ops: schema.fields.map((f) =>
      f.family === 'file'
        ? {
            ...base,
            signature: f.signature,
            label: f.label,
            kind: 'attach',
            file: {
              fileId: FILE_ID,
              name: 'resume.pdf',
              mimeType: 'application/pdf',
              size: RESUME.length,
            },
          }
        : {
            ...base,
            signature: f.signature,
            label: f.label,
            kind: 'type',
            value: must(VALUES[f.knownIntent ?? ''], f.signature),
          },
    ),
    needsYou: [],
    skipped: [],
    complete: true,
  };
}

let fixtures: FixtureServer;
let api: Server;
let files: Server;
let ctx: BrowserContext;
let sw: Worker;
let extDir = '';
let profileDir = '';
let plan: FillPlan;
const hits: Hit[] = [];
/** The fake API's send approval (T-955 part 3): the extension may read it and stop it. */
let sendingOn = true;
let filesOrigin = '';
/** Holds the resume download, so a test can act while the fill is still running. */
let fileDelayMs = 0;
let embedder: Server;
let embedOrigin = '';
let embedRaw = '';

const waitFor = async (pred: () => boolean, what: string, ms = 20_000) => {
  const end = Date.now() + ms;
  while (!pred()) {
    if (Date.now() > end)
      throw new Error(
        `timed out waiting for ${what}: ${JSON.stringify(hits.map((h) => [h.path, h.auth]))}`,
      );
    await new Promise((r) => setTimeout(r, 50));
  }
};
const hitsOf = (path: RegExp) => hits.filter((h) => path.test(h.path));

beforeAll(async () => {
  fixtures = await startFixtureServer();
  const url = fixtures.applyUrl('greenhouse', 'minimal');
  const match = must(greenhouse.detect(new URL(url)), 'match');
  const schema = await greenhouse.fetchSchema(match, async (u) => {
    const r = await fetch(u);
    return { status: r.status, json: r.status === 200 ? ((await r.json()) as unknown) : null };
  });
  plan = planFor(must(schema, 'schema'));

  const f = await listen((req, _body, res) => {
    hits.push({ method: req.method ?? '', path: req.url ?? '', auth: undefined, body: null });
    if (req.url?.startsWith(`/resume/${FILE_ID}`) === true) {
      setTimeout(() => {
        res.writeHead(200, {
          'content-type': 'application/pdf',
          'content-length': String(RESUME.length),
        });
        res.end(Buffer.from(RESUME));
      }, fileDelayMs);
      return;
    }
    res.writeHead(404).end();
  });
  files = f.server;
  filesOrigin = f.origin;

  const a = await listen((req, body, res) => {
    const path = req.url ?? '';
    const parsed: unknown = body === '' ? null : JSON.parse(body);
    hits.push({ method: req.method ?? '', path, auth: req.headers.authorization, body: parsed });
    const json = (status: number, v: unknown) => {
      res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' });
      res.end(JSON.stringify(v));
    };
    if (req.headers.authorization !== `Bearer ${ACCESS}`) {
      json(401, { error: { code: 'unauthenticated', message: 'no', traceId: 't' } });
      return;
    }
    if (path === '/v1/send-approval' && req.method === 'GET') {
      json(200, {
        version: 1,
        text: currentSendApprovalText(),
        approval: {
          status: sendingOn ? 'active' : 'withdrawn',
          textVersion: 1,
          scope: {
            profileIds: [READY_OK],
            dailyLimit: 5,
            minFit: 50,
            excludedCompanyIds: [],
            answerGroups: ['contact'],
          },
          grantedAt: '2026-12-25T10:00:00.000Z',
          changedAt: '2026-12-25T10:00:00.000Z',
          withdrawnAt: sendingOn ? null : '2026-12-26T10:00:00.000Z',
        },
        ask: false,
      });
      return;
    }
    if (path.startsWith('/v1/send-approval') && req.method === 'DELETE') {
      sendingOn = false;
      json(200, { withdrawnAt: '2026-12-26T10:00:00.000Z', alreadySending: 0 });
      return;
    }
    if (path === '/v1/applications/ready') {
      json(200, {
        items: [
          {
            applicationId: READY_OK,
            title: 'Backend Engineer',
            company: 'Acme',
            applyUrl: fixtures.applyUrl('greenhouse', 'minimal'),
            ats: 'greenhouse',
            approvedAt: '2026-12-23T10:00:00.000Z',
          },
          {
            applicationId: READY_ELSEWHERE,
            title: '<b>Data</b> Engineer',
            company: 'Elsewhere',
            applyUrl: 'https://jobs.example.test/1',
            ats: null,
            approvedAt: '2026-12-23T11:00:00.000Z',
          },
        ],
      });
    } else if (path === '/v1/extension/fill-session') {
      json(200, {
        applicationId: APP_ID,
        ats: 'greenhouse',
        lane: 'one_tap',
        state: 'awaiting_review',
        plan,
      });
    } else if (path === `/v1/applications/${APP_ID}/file`) {
      json(200, {
        url: `${filesOrigin}/resume/${FILE_ID}?sig=e2e`,
        expiresInSeconds: 300,
        name: 'resume.pdf',
        mimeType: 'application/pdf',
        size: RESUME.length,
      });
    } else if (path === `/v1/applications/${APP_ID}/resume-artifact`) {
      // T-704 §8: the tailored resume comes in the response, never from the files host.
      json(200, {
        name: 'resume.pdf',
        mimeType: 'application/pdf',
        sha256: createHash('sha256').update(RESUME).digest('hex'),
        size: RESUME.length,
        contentBase64: Buffer.from(RESUME).toString('base64'),
      });
    } else if (path === `/v1/applications/${APP_ID}/outcome`) {
      json(200, { state: 'submitted', changed: true });
    } else {
      json(404, { error: { code: 'not_found', message: 'no', traceId: 't' } });
    }
  });
  api = a.server;

  // The embedding site: a different origin (localhost) from the fixtures (127.0.0.1).
  const e = await listen((req, _body, res) => {
    const u = new URL(req.url ?? '/', 'http://x');
    const frame = (src: string, attrs = '') =>
      `<!doctype html><title>Careers</title><h1>Careers at Acme</h1><iframe src="${src}" width="900" height="1000" ${attrs}></iframe>`;
    const ghUrl = `${fixtures.applyUrl('greenhouse', 'minimal')}?embed=1`;
    const html = (body: string, extra: Record<string, string> = {}) => {
      res.writeHead(200, { 'content-type': 'text/html', ...extra });
      res.end(body);
    };
    if (u.pathname === '/embed') html(frame(ghUrl));
    // A sandboxed embedder has an opaque origin, which Chrome lists as "null" in ancestorOrigins.
    else if (u.pathname === '/hidden') {
      html(frame(ghUrl), { 'content-security-policy': 'sandbox allow-scripts' });
    } else if (u.pathname === '/invisible') html(frame(ghUrl, 'style="opacity:0"'));
    else if (u.pathname === '/tiny')
      html(frame(ghUrl).replace('width="900" height="1000"', 'width="50" height="50"'));
    else if (u.pathname === '/nested') html(frame(`${embedOrigin}/embed`));
    else if (u.pathname === '/plain') {
      html('<!doctype html><title>Plain</title><form><input name="first_name" value=""></form>');
    } else if (u.pathname === '/plain-embed') {
      html(frame(`${embedRaw}/plain`));
    } else res.writeHead(404).end();
  });
  embedder = e.server;
  embedRaw = e.origin;
  embedOrigin = e.origin.replace('127.0.0.1', 'localhost');

  extDir = mkdtempSync(join(tmpdir(), 'ext-e2e-'));
  await buildExtension({
    target: 'test',
    apiOrigin: a.origin,
    appOrigin: 'http://127.0.0.1:9',
    filesOrigin,
    version: '0.1.0',
    outDir: extDir,
  });
  profileDir = mkdtempSync(join(tmpdir(), 'ext-profile-'));
  ctx = await chromium.launchPersistentContext(profileDir, {
    channel: 'chromium',
    headless: true,
    args: [`--disable-extensions-except=${extDir}`, `--load-extension=${extDir}`],
  });
  sw = ctx.serviceWorkers()[0] ?? (await ctx.waitForEvent('serviceworker'));
  // Paired: the token pair the pairing flow would have stored (storage.session only).
  await sw.evaluate(
    (access) =>
      (
        globalThis as unknown as {
          chrome: { storage: { session: { set(v: object): Promise<void> } } };
        }
      ).chrome.storage.session.set({
        'auth.tokens': {
          accessToken: access,
          refreshToken: 'r'.repeat(40),
          expiresAt: Date.now() + 3_600_000,
        },
      }),
    ACCESS,
  );
});

afterAll(async () => {
  await ctx.close();
  await Promise.all([close(api), close(files), close(embedder), fixtures.close()]);
  rmSync(extDir, { recursive: true, force: true });
  rmSync(profileDir, { recursive: true, force: true });
});

/**
 * A request the extension started for the last test's page (the background keeps going after the
 * page closes) must not land in the next test's hit log: wait until the log has been quiet.
 */
afterEach(async () => {
  for (const p of ctx.pages())
    if (p.url() !== 'about:blank') await p.close().catch(() => undefined);
  let seen = -1;
  while (seen !== hits.length) {
    seen = hits.length;
    await new Promise((r) => setTimeout(r, 600));
  }
});

beforeEach(() => {
  hits.length = 0;
  fileDelayMs = 0;
  fixtures.store.clear();
});

const setAutoFill = (on: boolean) =>
  sw.evaluate(
    (v) =>
      (
        globalThis as unknown as {
          chrome: { storage: { local: { set(v: object): Promise<void> } } };
        }
      ).chrome.storage.local.set({ prefs: { autoFillOnOpen: v } }),
    on,
  );

describe('unpacked extension on the fixtures (T-408)', () => {
  it('with auto-fill off, opening the page asks for nothing and fills nothing', async () => {
    await setAutoFill(false);
    const page = await ctx.newPage();
    await page.goto(fixtures.applyUrl('greenhouse', 'minimal'));
    await page.waitForTimeout(1500);
    expect(hitsOf(/fill-session/)).toEqual([]);
    expect(await page.locator('input[name="first_name"]').inputValue()).toBe('');
    await page.close();
  });

  it('attaches the tailored resume from the API response, not the files host (T-704)', async () => {
    const before = plan;
    plan = {
      ...plan,
      ops: plan.ops.map((op) =>
        op.kind === 'attach' ? { ...op, file: { ...op.file, delivery: 'inline' } } : op,
      ),
    };
    try {
      await setAutoFill(true);
      const page = await ctx.newPage();
      await page.goto(fixtures.applyUrl('greenhouse', 'minimal'));
      await waitFor(() => hitsOf(/resume-artifact/).length > 0, 'inline resume');
      await page.waitForFunction(
        () => document.querySelector<HTMLInputElement>('input[name="resume"]')?.files?.length,
      );
      expect(hitsOf(/resume-artifact/)[0]?.body).toEqual({ fileId: FILE_ID });
      expect(hitsOf(/\/resume\//)).toEqual([]);
      expect(hitsOf(/\/file$/)).toEqual([]);
      const attached = await page.locator('input[type="file"][name="resume"]').evaluate((el) => {
        const f = (el as HTMLInputElement).files?.[0];
        return f === undefined ? null : { name: f.name, size: f.size, type: f.type };
      });
      expect(attached).toEqual({
        name: 'resume.pdf',
        size: RESUME.length,
        type: 'application/pdf',
      });
      expect(fixtures.store.list({ variantId: 'minimal' })).toEqual([]);
      await page.close();
    } finally {
      plan = before;
      await setAutoFill(false);
    }
  });

  it('fills the approved plan with the resume, never submits, and reports the user’s submit', async () => {
    await setAutoFill(true);
    const page = await ctx.newPage();
    const url = fixtures.applyUrl('greenhouse', 'minimal');
    await page.goto(url);

    await waitFor(() => hitsOf(/\/resume\//).length > 0, 'resume download');
    await page.waitForFunction(
      () => document.querySelector<HTMLInputElement>('input[name="email"]')?.value,
    );
    // The fill is done once its overlay is drawn: the resume is attached last, after its download
    // (the system journey's step 6 waits for the same marker).
    await page.locator('#autopilot-fill-overlay').waitFor({ state: 'attached' });
    // The plan was asked for this page, with the bearer token, and the file through the API.
    const [session] = hitsOf(/fill-session/);
    expect(session?.body).toEqual({ url });
    expect(session?.auth).toBe(`Bearer ${ACCESS}`);
    expect(hitsOf(/\/file$/)[0]?.body).toEqual({ fileId: FILE_ID });
    expect(await page.locator('input[name="first_name"]').inputValue()).toBe('Ada');
    expect(await page.locator('input[name="last_name"]').inputValue()).toBe('Lovelace');
    const attached = await page.locator('input[type="file"][name="resume"]').evaluate((el) => {
      const f = (el as HTMLInputElement).files?.[0];
      return f === undefined ? null : { name: f.name, size: f.size, type: f.type };
    });
    expect(attached).toEqual({ name: 'resume.pdf', size: RESUME.length, type: 'application/pdf' });

    // AC 1: the extension filled and stopped. Nothing reached the fixture, no outcome was sent.
    await page.waitForTimeout(1000);
    expect(fixtures.store.list({ variantId: 'minimal' })).toEqual([]);
    expect(hitsOf(/outcome/)).toEqual([]);
    // The page never sees the token or the plan in its own world.
    expect(await page.evaluate(() => JSON.stringify(Object.keys(window)))).not.toMatch(
      /autopilot/i,
    );

    // The user presses Submit; the extension reports the confirmation it then sees.
    await page.locator('form button[type="submit"], form input[type="submit"]').first().click();
    await waitFor(() => hitsOf(/outcome/).length > 0, 'outcome');
    expect(hitsOf(/outcome/)[0]?.body).toMatchObject({ outcome: 'submitted' });
    const [sub] = fixtures.store.list({ variantId: 'minimal' });
    expect(sub?.outcome).toBe('accepted');
    expect(sub?.values.first_name).toBe('Ada');
    expect(sub?.files.resume?.size).toBe(RESUME.length);
    await page.close();
  });
});

describe('a submit while the fill is still running (T-814: system journey step 6 flake)', () => {
  it('reports the user’s submit made before the fill finished', async () => {
    await setAutoFill(true);
    // The resume download is held, so the text fields are filled while the fill is still running.
    fileDelayMs = 3000;
    const page = await ctx.newPage();
    await page.goto(fixtures.applyUrl('greenhouse', 'minimal'));
    await page.waitForFunction(
      () => document.querySelector<HTMLInputElement>('input[name="email"]')?.value,
    );
    expect(hitsOf(/outcome/)).toEqual([]);
    // The overlay comes only when the whole plan has run: the system journey waits for it.
    expect(await page.locator('#autopilot-fill-overlay').count()).toBe(0);
    // The user attaches a resume of their own and submits before the extension's download is in.
    await page.locator('input[type="file"][name="resume"]').setInputFiles({
      name: 'mine.pdf',
      mimeType: 'application/pdf',
      buffer: Buffer.from(RESUME),
    });
    await page.locator('form button[type="submit"], form input[type="submit"]').first().click();
    await waitFor(() => hitsOf(/outcome/).length > 0, 'outcome');
    expect(hitsOf(/outcome/)[0]?.body).toMatchObject({ outcome: 'submitted' });
    expect(fixtures.store.list({ variantId: 'minimal' })[0]?.outcome).toBe('accepted');
    await page.close();
  });
});

/**
 * Presses "Fill this page" for the active tab, as the side panel does. A real side panel cannot be
 * opened headlessly, so the test build exposes the background's message handler to the test.
 */
const pressFill = (frameId?: number) =>
  sw.evaluate(async (frame) => {
    const { __autopilotTest, chrome } = globalThis as unknown as {
      __autopilotTest: { handle(raw: object, sender: object): Promise<unknown> };
      chrome: {
        runtime: { id: string; getURL(p: string): string };
        tabs: { query(q: object): Promise<{ id: number }[]> };
      };
    };
    const [tab] = await chrome.tabs.query({ active: true });
    return __autopilotTest.handle(
      { type: 'panel.fill', tabId: tab?.id, ...(frame === undefined ? {} : { frameId: frame }) },
      { id: chrome.runtime.id, url: chrome.runtime.getURL('sidepanel.html') },
    );
  }, frameId);

describe('embedded application forms (T-726 AC 1, AC 2)', () => {
  it('fills a Greenhouse form embedded on another origin after the user presses Fill, and never submits', async () => {
    await setAutoFill(true); // auto-fill never applies to an embedded form
    const page = await ctx.newPage();
    await page.bringToFront();
    await page.goto(`${embedOrigin}/embed`);
    const frame = page.frameLocator('iframe');
    await frame.locator('input[name="first_name"]').waitFor();
    await page.waitForTimeout(1500);
    // No auto-fill: the page loaded, the frame is ready, nothing was asked for.
    expect(hitsOf(/fill-session/)).toEqual([]);
    expect(await frame.locator('input[name="first_name"]').inputValue()).toBe('');

    expect(await pressFill()).toEqual({ ok: true });
    await waitFor(() => hitsOf(/\/resume\//).length > 0, 'resume download');
    await expect
      .poll(() => frame.locator('input[name="email"]').inputValue(), { timeout: 10_000 })
      .toBe('ada@example.com');
    expect(await frame.locator('input[name="first_name"]').inputValue()).toBe('Ada');
    // The frame's own URL decided the application; the embedder is only display data.
    const [session] = hitsOf(/fill-session/);
    expect(session?.body).toEqual({
      url: `${fixtures.applyUrl('greenhouse', 'minimal')}?embed=1`,
      embeddedIn: { host: 'localhost' },
    });
    // AC 2: filled, not submitted. The embedding page was never touched.
    await page.waitForTimeout(500);
    expect(fixtures.store.list({ variantId: 'minimal' })).toEqual([]);
    expect(await page.locator('h1').textContent()).toBe('Careers at Acme');

    // The user presses Submit inside the frame: exactly one submission, and the outcome follows.
    await frame.locator('form button[type="submit"], form input[type="submit"]').first().click();
    await waitFor(() => hitsOf(/outcome/).length > 0, 'outcome');
    expect(hitsOf(/outcome/)[0]?.body).toMatchObject({ outcome: 'submitted' });
    expect(fixtures.store.list({ variantId: 'minimal' })).toHaveLength(1);
    await page.close();
  });

  it.each([
    ['a double-nested embed', '/nested', 'nested_frame'],
    ['an embedder with an opaque origin (CSP sandbox)', '/hidden', 'hidden_embedder'],
    ['a frame made invisible with opacity', '/invisible', 'not_visible'],
    ['a 50-pixel frame', '/tiny', 'frame_too_small'],
  ])('refuses %s and fills nothing', async (_n, path, reason) => {
    const page = await ctx.newPage();
    await page.bringToFront();
    await page.goto(`${embedOrigin}${path}`);
    const frame = page.frameLocator('iframe');
    await frame
      .locator('input[name="first_name"]')
      .waitFor({ state: 'attached' })
      .catch(() => undefined);
    await page.waitForTimeout(1200);
    expect(await pressFill()).toMatchObject({ ok: false, reason });
    await page.waitForTimeout(500);
    expect(hitsOf(/fill-session/)).toEqual([]);
    expect(hitsOf(/\/resume\//)).toEqual([]);
    await page.close();
  });

  it('never touches a frame that is not an adapter page', async () => {
    await setAutoFill(true);
    const page = await ctx.newPage();
    await page.goto(`${embedOrigin}/plain-embed`);
    const frame = page.frameLocator('iframe');
    await frame.locator('input[name="first_name"]').waitFor();
    await page.waitForTimeout(1500);
    expect(hitsOf(/fill-session/)).toEqual([]);
    expect(await frame.locator('input[name="first_name"]').inputValue()).toBe('');
    await page.close();
  });
});

/** Sends a panel message to the background as the side panel would (see `pressFill`). */
const panelSend = (msg: object) =>
  sw.evaluate(async (m) => {
    const { __autopilotTest, chrome } = globalThis as unknown as {
      __autopilotTest: { handle(raw: object, sender: object): Promise<unknown> };
      chrome: { runtime: { id: string; getURL(p: string): string } };
    };
    return __autopilotTest.handle(m, {
      id: chrome.runtime.id,
      url: chrome.runtime.getURL('sidepanel.html'),
    });
  }, msg);

describe('ready to submit on this computer (T-732 part 3)', () => {
  it('lists ready jobs with names only, oldest first, and marks the one it cannot open', async () => {
    const reply = (await panelSend({ type: 'panel.ready' })) as {
      items: { applicationId: string; title: string; openable: boolean }[];
    };
    expect(reply.items.map((i) => [i.applicationId, i.openable])).toEqual([
      [READY_OK, true],
      [READY_ELSEWHERE, false],
    ]);
    // The panel is never handed a URL.
    expect(JSON.stringify(reply)).not.toMatch(/https?:/);
    expect(hitsOf(/\/v1\/applications\/ready/)[0]?.auth).toBe(`Bearer ${ACCESS}`);
  });

  it('"Open job" opens the checked posting in a new tab and fills or submits nothing', async () => {
    await setAutoFill(false);
    const opened = ctx.waitForEvent('page');
    expect(await panelSend({ type: 'panel.openReady', applicationId: READY_OK })).toEqual({
      opened: true,
    });
    const page = await opened;
    await page.waitForLoadState();
    expect(page.url()).toBe(fixtures.applyUrl('greenhouse', 'minimal'));
    await page.waitForTimeout(1000);
    expect(hitsOf(/fill-session/)).toEqual([]);
    expect(fixtures.store.list({ variantId: 'minimal' })).toEqual([]);
    expect(hitsOf(/outcome/)).toEqual([]);
    await page.close();
  });

  it('opens nothing for a job on an unsupported site or one that is not ready', async () => {
    const before = ctx.pages().length;
    expect(await panelSend({ type: 'panel.openReady', applicationId: READY_ELSEWHERE })).toEqual({
      opened: false,
      error: 'unsupported',
    });
    expect(await panelSend({ type: 'panel.openReady', applicationId: APP_ID })).toEqual({
      opened: false,
      error: 'not_ready',
    });
    // A URL in the message is refused outright: the panel may only name an application.
    expect(
      await panelSend({
        type: 'panel.openReady',
        applicationId: READY_OK,
        url: 'https://evil.example',
      }),
    ).toEqual({ error: 'rejected' });
    await new Promise((r) => setTimeout(r, 500));
    expect(ctx.pages().length).toBe(before);
  });

  it('the side panel reads the sending status and stops it, and never calls anything that turns it on (T-955 part 3)', async () => {
    sendingOn = true;
    expect(await panelSend({ type: 'panel.sending' })).toEqual({ sending: 'on' });
    expect(await panelSend({ type: 'panel.stopSending' })).toEqual({
      stopped: true,
      alreadySending: 0,
    });
    expect(await panelSend({ type: 'panel.sending' })).toEqual({ sending: 'off' });
    const sent = hitsOf(/\/v1\/send-approval/);
    expect(sent.map((h) => h.method)).toEqual(['GET', 'DELETE', 'GET']);
    expect(sent.every((h) => h.auth === `Bearer ${ACCESS}`)).toBe(true);
    sendingOn = true;
  });

  it('the side panel shows the ready list first, as text', async () => {
    // A real side panel cannot be opened headlessly, and the background refuses panel messages
    // from a tab. So the built panel page and bundle run in a plain page whose chrome.runtime
    // forwards to the real background, as the side panel's own messages would arrive.
    const panel = await ctx.newPage();
    await panel.exposeFunction('__panelSend', (m: object) => panelSend(m));
    // The page's own script tag is dropped with the DOM parser, then the bundle is added below.
    const html = readFileSync(join(extDir, 'sidepanel.html'), 'utf8');
    await panel.evaluate((source) => {
      const doc = new DOMParser().parseFromString(source, 'text/html');
      for (const s of doc.querySelectorAll('script')) s.remove();
      document.replaceChild(
        document.importNode(doc.documentElement, true),
        document.documentElement,
      );
    }, html);
    await panel.evaluate(() => {
      const w = window as unknown as {
        __panelSend(m: object): Promise<unknown>;
        __fromBackground?: (m: unknown, sender: object) => void;
        chrome: object;
      };
      w.chrome = {
        runtime: {
          id: 'ext',
          sendMessage: (m: object) => w.__panelSend(m),
          onMessage: {
            addListener: (cb: (m: unknown, sender: object) => void) => {
              w.__fromBackground = cb;
            },
          },
        },
        tabs: { query: () => Promise.resolve([{ id: 5 }]) },
      };
    });
    await panel.addScriptTag({
      content: readFileSync(join(extDir, 'panel.js'), 'utf8'),
      type: 'module',
    });
    await panel.getByRole('heading', { name: 'Ready to submit' }).waitFor();
    const items = panel.locator('#ready-list li');
    await expect.poll(() => items.count()).toBe(2);
    expect(await items.nth(0).innerText()).toContain('Backend Engineer, Acme');
    expect(await items.nth(0).getByRole('button', { name: 'Open job' }).count()).toBe(1);
    // API text is written as text: the markup in a title is shown, not rendered.
    expect(await items.nth(1).innerText()).toContain('<b>Data</b> Engineer, Elsewhere');
    expect(await items.nth(1).locator('b').count()).toBe(0);
    expect(await items.nth(1).innerText()).toContain('Open this one from the web app.');
    expect(await items.nth(1).getByRole('button').count()).toBe(0);
    // The sending line and its one Stop button (T-955 part 3): on, then off after the click.
    await expect
      .poll(() => panel.locator('#sending-status').innerText())
      .toBe('Automatic sending is on.');
    await panel.getByRole('button', { name: 'Stop automatic sending' }).click();
    await expect
      .poll(() => panel.locator('#sending-status').innerText())
      .toBe('Automatic sending is off. You review every application.');
    expect(await panel.getByRole('button', { name: 'Stop automatic sending' }).isHidden()).toBe(
      true,
    );
    // The list comes before the current-page actions.
    const first = await panel.evaluate(() => {
      const ready = document.getElementById('ready');
      const fill = document.getElementById('fill');
      return ready !== null && fill !== null
        ? (ready.compareDocumentPosition(fill) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0
        : false;
    });
    expect(first).toBe(true);

    // T-708: the background says this tab's draft waits for approval. A notice from a tab, or
    // for another tab, is ignored; the button asks the background, which has no record for tab 5
    // here, so it answers that it cannot open it.
    const notice = (sender: object, tabId: number) =>
      panel.evaluate(
        ([s, t]) => {
          const w = window as unknown as { __fromBackground(m: unknown, s: object): void };
          w.__fromBackground({ type: 'fill.notice', tabId: t, notice: 'awaiting_review' }, s);
        },
        [sender, tabId] as const,
      );
    const reviewButton = panel.getByRole('button', { name: 'Review on the web' });
    await notice({ id: 'ext', tab: { id: 5 } }, 5);
    await notice({ id: 'ext' }, 6);
    await new Promise((r) => setTimeout(r, 200));
    expect(await reviewButton.isHidden()).toBe(true);
    await notice({ id: 'ext' }, 5);
    await reviewButton.waitFor();
    expect(await panel.locator('#status').innerText()).toBe(
      'Review and approve this application first.',
    );
    await reviewButton.click();
    await expect
      .poll(() => panel.locator('#status').innerText())
      .toBe('Could not open the review page. Open it from the web app.');
    await panel.close();
  });
});
