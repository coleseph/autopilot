/**
 * The built extension, unpacked in Chromium, against the fake ATS fixtures (T-408 §12, AC 1-3).
 * Everything stays on loopback: the fixture site, a fake API that serves the plan and a fake
 * files host that serves the resume. The extension fills; only the test, acting as the user,
 * presses Submit, and the extension then reports what it saw.
 */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { greenhouse } from '@autopilot/ats-adapters';
import type { FillPlan, FormSchema } from '@autopilot/ats-core';
import { startFixtureServer, type FixtureServer } from '@autopilot/fixtures-ats';
import { chromium, type BrowserContext, type Worker } from 'playwright';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { buildExtension } from '../scripts/build.js';

const APP_ID = '0190a0b0-0000-7000-8000-00000000a001';
const FILE_ID = '0190a0b0-0000-7000-8000-00000000f001';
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
let filesOrigin = '';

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
      res.writeHead(200, {
        'content-type': 'application/pdf',
        'content-length': String(RESUME.length),
      });
      res.end(Buffer.from(RESUME));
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
    if (path === '/v1/extension/fill-session') {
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
    } else if (path === `/v1/applications/${APP_ID}/outcome`) {
      json(200, { state: 'submitted', changed: true });
    } else {
      json(404, { error: { code: 'not_found', message: 'no', traceId: 't' } });
    }
  });
  api = a.server;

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
  await Promise.all([close(api), close(files), fixtures.close()]);
  rmSync(extDir, { recursive: true, force: true });
  rmSync(profileDir, { recursive: true, force: true });
});

beforeEach(() => {
  hits.length = 0;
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

  it('fills the approved plan with the resume, never submits, and reports the user’s submit', async () => {
    await setAutoFill(true);
    const page = await ctx.newPage();
    const url = fixtures.applyUrl('greenhouse', 'minimal');
    await page.goto(url);

    await waitFor(() => hitsOf(/\/resume\//).length > 0, 'resume download');
    await page.waitForFunction(
      () => document.querySelector<HTMLInputElement>('input[name="email"]')?.value,
    );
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
