/**
 * T-957: the built extension sends a covered application from its own tab, on the Greenhouse, Lever
 * and Ashby fixtures. Everything stays on loopback. The API here is a small stand-in that keeps the
 * real one's order (next, permit, redeem, result) and refuses what the real rules refuse; those
 * rules have their own tests in apps/api/src/extension-send.
 */
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ashby, greenhouse, lever } from '@autopilot/ats-adapters';
import { createPlaywrightDriver, type AtsAdapter, type FillPlan } from '@autopilot/ats-core';
import type { ExtensionPageFacts } from '@autopilot/contracts';
import { startFixtureServer, type FixtureServer } from '@autopilot/fixtures-ats';
import { chromium, type BrowserContext, type Page, type Worker } from 'playwright';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { buildExtension } from '../scripts/build.js';

type Vendor = 'greenhouse' | 'lever' | 'ashby';
const CASES: { vendor: Vendor; adapter: AtsAdapter }[] = [
  { vendor: 'greenhouse', adapter: greenhouse },
  { vendor: 'lever', adapter: lever },
  { vendor: 'ashby', adapter: ashby },
];
const APP_ID = '0190a0b0-0000-7000-8000-00000000a957';
const ATTEMPT_ID = '0190a0b0-0000-7000-8000-00000000b957';
const FILE_ID = '0190a0b0-0000-7000-8000-00000000f957';
const TOKEN = 't'.repeat(120);
const PERMIT = 'p'.repeat(43);
const RESUME = Buffer.from('%PDF-1.4 autopilot send resume');
const VALUES: Record<string, string> = {
  first_name: 'Ada',
  last_name: 'Lovelace',
  email: 'ada@example.com',
};

let fixtures: FixtureServer;
let api: Server;
let ctx: BrowserContext;
let extDir = '';
let profileDir = '';
const plans = new Map<Vendor, FillPlan>();

/** What the stand-in serves next, and everything it was asked. */
const queue: { vendor: Vendor; applyUrl: string }[] = [];
const calls: { path: string; body: Record<string, unknown> }[] = [];
let redeemStatus = 200;
let permitEnv = 'test';
let settled = false;

async function planFor(page: Page, adapter: AtsAdapter, url: string): Promise<FillPlan> {
  await page.goto(url);
  const schema = adapter.parseForm(await createPlaywrightDriver(page).snapshot());
  const base = { sensitivity: 'S1', source: 'account', factIds: [] } as const;
  return {
    version: 1,
    ats: adapter.ats,
    ops: schema.fields.map((f) => {
      const common = { ...base, signature: f.signature, label: f.label };
      const file = { fileId: FILE_ID, name: 'resume.pdf', mimeType: 'application/pdf' };
      return f.family === 'file'
        ? { ...common, kind: 'attach' as const, file: { ...file, size: RESUME.length } }
        : {
            ...common,
            kind: 'type' as const,
            value: VALUES[f.knownIntent ?? ''] ?? 'Ada Lovelace',
          };
    }),
    needsYou: [],
    skipped: [],
    complete: true,
  };
}

const error = (status: number, code: string): [number, unknown] => [
  status,
  { error: { code, message: code, traceId: 't' } },
];

function refusalOf(page: ExtensionPageFacts): string | null {
  if (page.checkClass === 'interactive') return 'interactive_check';
  if (page.signedIn) return 'account_signed_in';
  return page.issueKinds.some((k) => k !== 'page_error') ? 'page_not_ready' : null;
}

function reply(path: string, body: Record<string, unknown>): [number, unknown] {
  const step = /^\/v1\/extension\/send\/(\w+)$/.exec(path)?.[1];
  if (step === 'next') {
    const job = queue.shift();
    if (job === undefined) return [200, { idle: 'nothing_waiting' }];
    settled = false;
    const plan = plans.get(job.vendor);
    const file = { name: 'resume.pdf', mimeType: 'application/pdf' };
    const contentBase64 = RESUME.toString('base64');
    const attempt = {
      attemptId: ATTEMPT_ID,
      applicationId: APP_ID,
      ats: job.vendor,
      applyUrl: job.applyUrl,
      targetHost: new URL(job.applyUrl).host,
      traceId: 'trace',
      plan,
      files: (plan?.ops ?? [])
        .filter((o) => o.kind === 'attach')
        .map((o) => ({ ...file, ref: o.signature, contentBase64 })),
      token: TOKEN,
    };
    return [200, { attempt }];
  }
  if (step === 'permit' || step === 'redeem') {
    const refused = refusalOf(body['page'] as ExtensionPageFacts);
    if (refused !== null) return [200, { refused }];
    if (step === 'permit') {
      const expiresAt = new Date(Date.now() + 60_000).toISOString();
      return [200, { permit: PERMIT, expiresAt, env: permitEnv }];
    }
    return redeemStatus === 200 ? [200, { go: true }] : error(redeemStatus, 'forbidden');
  }
  if (step === 'result') {
    if (settled) return error(409, 'conflict');
    settled = true;
    return [200, { ok: true }];
  }
  return error(404, 'not_found');
}

async function startApi(): Promise<string> {
  api = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      const text = Buffer.concat(chunks).toString('utf8');
      const body = (text === '' ? {} : JSON.parse(text)) as Record<string, unknown>;
      const path = req.url ?? '';
      calls.push({ path: path.replace('/v1/extension/send/', ''), body });
      const [status, v] = reply(path, body);
      res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' });
      res.end(JSON.stringify(v));
    });
  });
  await new Promise<void>((r) => api.listen(0, '127.0.0.1', r));
  return `http://127.0.0.1:${String((api.address() as AddressInfo).port)}`;
}

/** The extension's worker as it runs now; it is a new one after a stop. */
const worker = async (): Promise<Worker> =>
  ctx.serviceWorkers().at(-1) ?? (await ctx.waitForEvent('serviceworker'));

/** The alarm, now: one turn of the worker, from asking for work to its report. */
const tick = async () => {
  const sw = await worker();
  await sw.evaluate(() =>
    (
      globalThis as unknown as { __autopilotTest: { send: { tick(): Promise<void> } } }
    ).__autopilotTest.send.tick(),
  );
};

interface Session {
  get(k?: string): Promise<Record<string, unknown>>;
  set(v: object): Promise<void>;
}
const journal = async () =>
  (await worker()).evaluate(async () => {
    const { storage } = (globalThis as unknown as { chrome: { storage: { session: Session } } })
      .chrome;
    return (await storage.session.get('send.attempt'))['send.attempt'] as
      { stage: string } | undefined;
  });

beforeAll(async () => {
  fixtures = await startFixtureServer();
  const origin = await startApi();
  const plain = await chromium.launch();
  const page = await plain.newPage();
  for (const c of CASES)
    plans.set(c.vendor, await planFor(page, c.adapter, fixtures.applyUrl(c.vendor, 'minimal')));
  await plain.close();
  extDir = mkdtempSync(join(tmpdir(), 'ext-send-'));
  await buildExtension({
    target: 'test',
    apiOrigin: origin,
    appOrigin: 'http://127.0.0.1:9',
    filesOrigin: 'http://127.0.0.1:9',
    version: '0.1.0',
    outDir: extDir,
  });
  profileDir = mkdtempSync(join(tmpdir(), 'ext-send-profile-'));
  ctx = await chromium.launchPersistentContext(profileDir, {
    channel: 'chromium',
    headless: true,
    args: [`--disable-extensions-except=${extDir}`, `--load-extension=${extDir}`],
  });
  await (
    await worker()
  ).evaluate(async () => {
    const { storage } = (globalThis as unknown as { chrome: { storage: { session: Session } } })
      .chrome;
    await storage.session.set({
      'auth.tokens': {
        accessToken: 'e2e-access',
        refreshToken: 'r'.repeat(40),
        expiresAt: Date.now() + 3_600_000,
      },
    });
  });
});

afterAll(async () => {
  await ctx.close();
  await fixtures.close();
  await new Promise<void>((r) => {
    api.close(() => {
      r();
    });
  });
  rmSync(extDir, { recursive: true, force: true });
  rmSync(profileDir, { recursive: true, force: true });
});

beforeEach(() => {
  calls.length = 0;
  queue.length = 0;
  redeemStatus = 200;
  permitEnv = 'test';
  fixtures.store.clear();
});
afterEach(async () => {
  await ctx.unrouteAll({ behavior: 'ignoreErrors' });
  // The attempt is over: nothing in hand and its tab is closed.
  expect(await journal()).toBeUndefined();
  expect(ctx.pages().filter((p) => p.url() !== 'about:blank')).toEqual([]);
});

const steps = () => calls.map((c) => c.path);
const outcomes = () => calls.filter((c) => c.path === 'result').map((c) => c.body['outcome']);
const sent = () => fixtures.store.list().map((s) => s.outcome);
const WHOLE = ['next', 'permit', 'redeem', 'result'];

describe.each(CASES)('$vendor: the browser sends (T-957)', ({ vendor }) => {
  const put = (query = '') =>
    queue.push({ vendor, applyUrl: `${fixtures.applyUrl(vendor, 'minimal')}${query}` });

  it('T-957 AC 1: a covered application is sent with no press by the person, and recorded once', async () => {
    put();
    const pages: { active: boolean }[] = [];
    ctx.once('page', (p) => {
      void p
        .evaluate(() => document.hasFocus())
        .then(
          (active) => pages.push({ active }),
          () => undefined,
        );
    });
    await tick();
    expect(steps()).toEqual(WHOLE);
    expect(outcomes()).toEqual(['submitted']);
    expect(sent()).toEqual(['accepted']);
    expect(calls[0]?.body).toEqual({});
    // Only the page's facts leave the browser, never a value.
    expect(JSON.stringify(calls)).not.toMatch(/Lovelace|ada@example/);
    // Nothing waits any more, so the next minute does nothing.
    await tick();
    expect(steps()).toEqual([...WHOLE, 'next']);
    expect(sent()).toEqual(['accepted']);
  });

  it('sends past a passive check and says that one is there', async () => {
    put('?challenge=captcha-passive');
    await tick();
    expect(calls[1]?.body['page']).toMatchObject({ checkClass: 'passive' });
    expect(outcomes()).toEqual(['submitted']);
  });

  it('a check that asks for a person stops before the press', async () => {
    put('?challenge=captcha-visible');
    await tick();
    expect(steps()).toEqual(['next', 'permit']);
    expect(sent()).toEqual([]);
  });

  it('a puzzle that the press brings up is a challenge, and nothing is pressed again', async () => {
    put('?challenge=captcha-passive');
    await ctx.route(`${new URL(fixtures.applyUrl(vendor, 'minimal')).origin}/**`, (route) =>
      route.request().method() === 'POST'
        ? route.continue({ url: route.request().url().replace('captcha-passive', 'captcha') })
        : route.continue(),
    );
    await tick();
    expect(outcomes()).toEqual(['challenge']);
    expect(sent()).toEqual(['blocked_challenge']);
  });
});

describe('the last moment (T-957)', () => {
  const put = (query = '') =>
    queue.push({
      vendor: 'greenhouse',
      applyUrl: `${fixtures.applyUrl('greenhouse', 'minimal')}${query}`,
    });

  it('T-957 AC 7: a page signed in to MyGreenhouse stops at the permit', async () => {
    put('?account=signed_in');
    await tick();
    expect(calls[1]?.body['page']).toMatchObject({ signedIn: true });
    expect(steps()).toEqual(['next', 'permit']);
    expect(sent()).toEqual([]);
    put('?account=signed_out');
    await tick();
    expect(outcomes()).toEqual(['submitted']);
  });

  it('T-957 AC 5: a page that shows neither a confirmation nor an error is unclear', async () => {
    put();
    const { origin } = new URL(fixtures.applyUrl('greenhouse', 'minimal'));
    await ctx.route(`${origin}/**`, async (route) => {
      if (route.request().method() !== 'POST') return route.continue();
      // The content script watches this page for its whole time and finds nothing it knows.
      return route.fulfill({ contentType: 'text/html', body: '<h1>One moment</h1>' });
    });
    await tick();
    expect(outcomes()).toEqual(['unclear']);
    await tick();
    expect(steps()).toEqual([...WHOLE, 'next']);
  }, 90_000);

  it('a refused redemption presses nothing and keeps the browser paired', async () => {
    put();
    redeemStatus = 403;
    await tick();
    expect(steps()).toEqual(WHOLE);
    expect(outcomes()).toEqual(['not_clicked']);
    expect(sent()).toEqual([]);
    redeemStatus = 200;
    put();
    await tick();
    expect(outcomes()).toEqual(['not_clicked', 'submitted']);
  });

  it('T-957 AC 2: a permit from another environment is never redeemed', async () => {
    put();
    permitEnv = 'prod';
    await tick();
    expect(steps()).toEqual(['next', 'permit', 'result']);
    expect(outcomes()).toEqual(['not_clicked']);
    expect(sent()).toEqual([]);
  });

  it('T-957 AC 1: a worker stopped after the press reports once and never presses again', async () => {
    put();
    let release: () => void = () => undefined;
    const held = new Promise<void>((r) => (release = r));
    let posts = 0;
    const { origin } = new URL(fixtures.applyUrl('greenhouse', 'minimal'));
    await ctx.route(`${origin}/**`, async (route) => {
      if (route.request().method() === 'POST') {
        posts += 1;
        await held;
      }
      await route.continue();
    });
    void tick().catch(() => undefined);
    await expect.poll(() => posts, { timeout: 20_000 }).toBe(1);
    expect(await journal()).toMatchObject({ stage: 'pressing' });

    await (
      await worker()
    ).evaluate(() => {
      (globalThis as unknown as { __stopped: boolean }).__stopped = true;
    });
    // Chrome stops the worker; the site answers while there is none.
    const helper = await ctx.newPage();
    await helper.goto('chrome://serviceworker-internals/');
    await helper.locator('[data-command="stop"]').click();
    await helper.getByText('Running Status: STOPPED').waitFor();
    release();
    // The site's next page speaks to the extension, which starts a new worker.
    const fresh = async () => (await worker()).evaluate(() => !('__stopped' in globalThis));
    await expect.poll(fresh, { timeout: 20_000 }).toBe(true);
    await tick();
    await helper.close();
    expect(outcomes()).toEqual(['submitted']);
    expect(posts).toBe(1);
    expect(sent()).toEqual(['accepted']);
  }, 60_000);
});
