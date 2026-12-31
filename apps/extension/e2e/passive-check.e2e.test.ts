/**
 * T-889: the built extension on forms that carry a bot check, on the Greenhouse, Lever and Ashby
 * fixtures. Everything stays on loopback. A form whose only check is passive (T-954) is filled and
 * waits: only the test, acting as the person, presses Submit. A check that asks for anything stops
 * the fill before the next field.
 */
import { createHash } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ashby, greenhouse, lever } from '@autopilot/ats-adapters';
import { createPlaywrightDriver, type AtsAdapter, type FillPlan } from '@autopilot/ats-core';
import { startFixtureServer, type FixtureServer } from '@autopilot/fixtures-ats';
import { chromium, type BrowserContext, type Page, type Worker } from 'playwright';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { buildExtension } from '../scripts/build.js';

const APP_ID = '0190a0b0-0000-7000-8000-00000000a889';
const FILE_ID = '0190a0b0-0000-7000-8000-00000000f889';
const RESUME = Buffer.from('%PDF-1.4 autopilot passive check resume');
const VALUES: Record<string, string> = {
  first_name: 'Ada',
  last_name: 'Lovelace',
  email: 'ada@example.com',
};
const CASES: { vendor: 'greenhouse' | 'lever' | 'ashby'; adapter: AtsAdapter }[] = [
  { vendor: 'greenhouse', adapter: greenhouse },
  { vendor: 'lever', adapter: lever },
  { vendor: 'ashby', adapter: ashby },
];

let fixtures: FixtureServer;
let api: Server;
let ctx: BrowserContext;
let extDir = '';
let profileDir = '';
const plans = new Map<string, FillPlan>();
const hits: { path: string; body: unknown }[] = [];

/** The plan the API would serve for the fixture's `minimal` form, read from the plain page. */
async function planFor(page: Page, adapter: AtsAdapter, url: string): Promise<FillPlan> {
  await page.goto(url);
  const schema = adapter.parseForm(await createPlaywrightDriver(page).snapshot());
  const base = { sensitivity: 'S1', source: 'account', factIds: [] } as const;
  return {
    version: 1,
    ats: adapter.ats,
    ops: schema.fields.map((f) => {
      const common = { ...base, signature: f.signature, label: f.label };
      if (f.family === 'file') {
        const file = {
          fileId: FILE_ID,
          name: 'resume.pdf',
          mimeType: 'application/pdf',
          size: RESUME.length,
          delivery: 'inline' as const,
        };
        return { ...common, kind: 'attach' as const, file };
      }
      const value = VALUES[f.knownIntent ?? ''] ?? 'Ada Lovelace';
      return { ...common, kind: 'type' as const, value };
    }),
    needsYou: [],
    skipped: [],
    complete: true,
  };
}

function reply(path: string, body: unknown): [number, unknown] {
  if (path === '/v1/extension/fill-session') {
    const { url } = body as { url: string };
    const c = CASES.find((x) => x.adapter.detect(new URL(url)) !== null);
    if (c !== undefined)
      return [
        200,
        {
          applicationId: APP_ID,
          ats: c.vendor,
          lane: 'one_tap',
          state: 'approved',
          plan: plans.get(c.vendor),
        },
      ];
  }
  if (path === `/v1/applications/${APP_ID}/resume-artifact`)
    return [
      200,
      {
        name: 'resume.pdf',
        mimeType: 'application/pdf',
        sha256: createHash('sha256').update(RESUME).digest('hex'),
        size: RESUME.length,
        contentBase64: RESUME.toString('base64'),
      },
    ];
  if (path === `/v1/applications/${APP_ID}/outcome`)
    return [200, { state: 'submitted', changed: true }];
  return [404, { error: { code: 'not_found', message: 'no', traceId: 't' } }];
}

beforeAll(async () => {
  fixtures = await startFixtureServer();
  api = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      const text = Buffer.concat(chunks).toString('utf8');
      const body: unknown = text === '' ? null : JSON.parse(text);
      const path = req.url ?? '';
      hits.push({ path, body });
      const [status, v] = reply(path, body);
      res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' });
      res.end(JSON.stringify(v));
    });
  });
  await new Promise<void>((r) => api.listen(0, '127.0.0.1', r));
  const { port } = api.address() as AddressInfo;

  const plain = await chromium.launch();
  const page = await plain.newPage();
  for (const c of CASES)
    plans.set(c.vendor, await planFor(page, c.adapter, fixtures.applyUrl(c.vendor, 'minimal')));
  await plain.close();

  extDir = mkdtempSync(join(tmpdir(), 'ext-passive-'));
  await buildExtension({
    target: 'test',
    apiOrigin: `http://127.0.0.1:${String(port)}`,
    appOrigin: 'http://127.0.0.1:9',
    filesOrigin: 'http://127.0.0.1:9',
    version: '0.1.0',
    outDir: extDir,
  });
  profileDir = mkdtempSync(join(tmpdir(), 'ext-passive-profile-'));
  ctx = await chromium.launchPersistentContext(profileDir, {
    channel: 'chromium',
    headless: true,
    args: [`--disable-extensions-except=${extDir}`, `--load-extension=${extDir}`],
  });
  const sw: Worker = ctx.serviceWorkers()[0] ?? (await ctx.waitForEvent('serviceworker'));
  // Paired, with "fill when I open a form" on.
  await sw.evaluate(async () => {
    interface Area {
      set(v: object): Promise<void>;
    }
    const { storage } = (
      globalThis as unknown as { chrome: { storage: { session: Area; local: Area } } }
    ).chrome;
    await storage.session.set({
      'auth.tokens': {
        accessToken: 'e2e-access',
        refreshToken: 'r'.repeat(40),
        expiresAt: Date.now() + 3_600_000,
      },
    });
    await storage.local.set({ prefs: { autoFillOnOpen: true } });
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
  hits.length = 0;
  fixtures.store.clear();
});
afterEach(async () => {
  for (const p of ctx.pages()) if (p.url() !== 'about:blank') await p.close();
});

const until = (pred: () => boolean, message: string) =>
  expect.poll(pred, { message, timeout: 20_000 }).toBe(true);
const outcomes = () =>
  hits.filter((h) => h.path.endsWith('/outcome')).map((h) => h.body as Record<string, unknown>);

/** Every event the page sees while it is filled: type, target and whether the browser made it. */
const recordEvents = (page: Page) =>
  page.addInitScript(() => {
    const seen: string[] = [];
    (globalThis as unknown as { __seen: string[] }).__seen = seen;
    const types = ['input', 'change', 'click', 'submit', 'focusin', 'focusout', 'beforeinput'];
    types.push('keydown', 'keyup', 'pointerdown', 'pointerup', 'pointermove', 'mousemove');
    types.push('mousedown', 'mouseup', 'paste', 'scroll');
    for (const type of types)
      window.addEventListener(
        type,
        (e) => {
          const t = e.target as { name?: string; id?: string; tagName?: string };
          seen.push(`${type}:${t.name ?? t.id ?? t.tagName ?? ''}:${String(e.isTrusted)}`);
        },
        { capture: true, passive: true },
      );
  });
const eventsOf = (page: Page) =>
  page.evaluate(() => (globalThis as unknown as { __seen: string[] }).__seen);
const typedValues = (page: Page) =>
  page.evaluate(() =>
    [...document.querySelectorAll('input')]
      .filter((i) => ['text', 'email'].includes(i.type) && i.value !== '')
      .map((i) => i.value),
  );

/** Hidden controls and text areas the plan does not name: how many of them hold anything. */
const untouched = (page: Page) =>
  page.evaluate(
    () =>
      [...document.querySelectorAll<HTMLInputElement>('textarea, input[type="hidden"]')].filter(
        (e) => e.value !== '',
      ).length,
  );

/** Opens a form and waits until the extension has finished with it (it draws its overlay last). */
async function openAndFill(url: string, prepare?: (p: Page) => Promise<unknown>): Promise<Page> {
  const page = await ctx.newPage();
  await recordEvents(page);
  await prepare?.(page);
  await page.goto(url);
  await page.locator('#autopilot-fill-overlay').waitFor({ state: 'attached' });
  return page;
}
const pressSubmit = (page: Page) =>
  page.locator('form[data-fixture-form] button[type="submit"]').click();

describe.each(CASES)('$vendor form with a bot check (T-889)', (c) => {
  const url = (flag?: string) =>
    `${fixtures.applyUrl(c.vendor, 'minimal')}${flag === undefined ? '' : `?challenge=${flag}`}`;
  const fields = () => (plans.get(c.vendor)?.ops ?? []).filter((o) => o.kind === 'type').length;

  it('T-889 AC 1, T-889 AC 4: a passive check changes nothing: same values, same events, no submit', async () => {
    const plain = await openAndFill(url());
    const without = { values: await typedValues(plain), events: await eventsOf(plain) };
    expect(without.values).toHaveLength(fields());

    const page = await openAndFill(url('captcha-passive'));
    expect(await typedValues(page)).toEqual(without.values);
    // Condition on #961: the input path and its events are the same with and without a check.
    const events = await eventsOf(page);
    expect(events).toEqual(without.events);
    expect(events.filter((e) => /captcha|turnstile/i.test(e))).toEqual([]);
    expect(await untouched(page)).toEqual(await untouched(plain));

    // It fills and waits: nothing was sent, and no outcome was reported.
    await page.waitForTimeout(500);
    expect(fixtures.store.list()).toEqual([]);
    expect(outcomes()).toEqual([]);

    // The person's own press is what submits it.
    await pressSubmit(page);
    await until(() => outcomes().length > 0, 'outcome');
    expect(outcomes()[0]).toMatchObject({ outcome: 'submitted' });
    expect(fixtures.store.list().map((s) => `${s.challenge}:${s.outcome}`)).toEqual([
      'captcha-passive:accepted',
    ]);
  });

  it('T-889 AC 2: a visible check stops the fill before the first field', async () => {
    const page = await openAndFill(url('captcha-visible'));
    expect(await typedValues(page)).toEqual([]);
    expect(await eventsOf(page)).toEqual([]);
  });

  it.each([
    [
      'a passive check that turns visible',
      `<iframe title="recaptcha challenge" width="400" height="500"></iframe>`,
    ],
    ['an unknown vendor', '<iframe title="funcaptcha" width="300" height="300"></iframe>'],
    ['an emailed code', '<input autocomplete="one-time-code" name="security_code">'],
    ['a login wall', '<input type="password" name="password">'],
  ])('T-889 AC 2: %s while filling stops it before the next field', async (_name, html) => {
    const page = await openAndFill(url('captcha-passive'), (p) =>
      p.addInitScript((markup) => {
        window.addEventListener(
          'input',
          () => {
            const box = document.createElement('div');
            box.innerHTML = markup;
            document.body.prepend(box);
          },
          { once: true, capture: true },
        );
      }, html),
    );
    expect(await typedValues(page)).toHaveLength(1);
    expect(fixtures.store.list()).toEqual([]);
  });

  it('T-889 AC 3: errors after the press are errors, not a challenge', async () => {
    // The site marks a rejected field on the page its server answers with (aria-invalid).
    const page = await openAndFill(url('captcha-passive'), (p) =>
      p.addInitScript(() => {
        document.addEventListener('DOMContentLoaded', () => {
          for (const e of document.querySelectorAll('[data-error-for]:not([hidden])'))
            e.closest('[data-field]')?.querySelector('input')?.setAttribute('aria-invalid', 'true');
        });
      }),
    );
    await page.locator('input[type="email"]').fill('');
    // The site's own page script would keep the press on the page; let its server answer.
    await page.evaluate(() => {
      for (const f of document.querySelectorAll('[data-required]'))
        f.removeAttribute('data-required');
    });
    await pressSubmit(page);
    await until(() => outcomes().length > 0, 'outcome');
    expect(outcomes()[0]).toMatchObject({ outcome: 'validation_errors' });
  });

  it('T-889 AC 3: a puzzle after the press is reported as a challenge', async () => {
    const page = await openAndFill(url('captcha-passive'));
    // The person's press is answered with the vendor's puzzle.
    await page.evaluate(() => {
      const f = document.querySelector<HTMLFormElement>('form[data-fixture-form]');
      if (f !== null) f.action = f.action.replace('captcha-passive', 'captcha');
    });
    await pressSubmit(page);
    await until(() => outcomes().length > 0, 'outcome');
    expect(outcomes()[0]).toMatchObject({ outcome: 'challenge' });
  });
});
