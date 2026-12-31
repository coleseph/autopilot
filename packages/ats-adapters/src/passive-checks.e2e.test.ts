/**
 * T-954 fixture e2e: each vendor's invisible and visible bot checks, classified in a real browser
 * and run through the real adapters, gate and fixture server.
 *
 * AC 1  the invisible check is passive, the widget is interactive
 * AC 2  with the switch off (the default), a page with any check is refused as before
 * AC 3  a passive check that turns into a puzzle after the click ends in needs_you, one click
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { chromium, type Browser, type Page } from 'playwright';
import {
  createPlaywrightDriver,
  createSubmitGate,
  detectChallenges,
  installRouteGuard,
  type AtsAdapter,
  type BrowserDriver,
  type FormSchema,
  type GuardLogger,
} from '@autopilot/ats-core';
import { startFixtureServer, type FixtureServer } from '@autopilot/fixtures-ats';
import { ashby, greenhouse, lever } from './index.js';
import * as ghProfile from './greenhouse/e2e/profile.js';
import * as lvProfile from './lever/e2e/profile.js';
import * as abProfile from './ashby/e2e/profile.js';

type Vendor = 'greenhouse' | 'lever' | 'ashby';
interface Case {
  vendor: Vendor;
  adapter: AtsAdapter;
  profile: typeof ghProfile | typeof lvProfile | typeof abProfile;
  /** The vendor's bot check on its hosted pages. */
  check: 'recaptcha' | 'hcaptcha';
  token: string;
}
const CASES: Case[] = [
  {
    vendor: 'greenhouse',
    adapter: greenhouse,
    profile: ghProfile,
    check: 'recaptcha',
    token: 'g-recaptcha-response',
  },
  {
    vendor: 'lever',
    adapter: lever,
    profile: lvProfile,
    check: 'hcaptcha',
    token: 'h-captcha-response',
  },
  {
    vendor: 'ashby',
    adapter: ashby,
    profile: abProfile,
    check: 'recaptcha',
    token: 'g-recaptcha-response',
  },
];

const quiet: GuardLogger = { info: () => undefined, warn: () => undefined };
const gateWith = (open: boolean | undefined) =>
  createSubmitGate({
    autoKilled: () => Promise.resolve(false),
    approvalCheck: () => Promise.resolve({ covered: true }),
    laneRecheck: () => Promise.resolve({ lane: 'auto', policyVersion: 'e2e' }),
    deployment: { env: 'test', isProd: false, reasons: ['e2e'] },
    ...(open === undefined ? {} : { passiveChecksOpen: () => Promise.resolve(open) }),
    logger: quiet,
  });

let server: FixtureServer;
let browser: Browser;

beforeAll(async () => {
  server = await startFixtureServer();
  browser = await chromium.launch();
});
afterAll(async () => {
  await browser.close();
  await server.close();
});

async function newPage(): Promise<Page> {
  const context = await browser.newContext();
  await installRouteGuard(context, { logger: quiet });
  return context.newPage();
}

const http = async (url: string) => {
  const res = await fetch(url);
  return { status: res.status, json: res.status === 200 ? ((await res.json()) as unknown) : null };
};

async function planFor(c: Case) {
  const match = c.adapter.detect(new URL(server.applyUrl(c.vendor, 'standard')));
  if (match === null) throw new Error('no match');
  let schema: FormSchema | null = await c.adapter.fetchSchema(match, http);
  if (schema === null) {
    // No form API (Lever, Ashby): the DOM of the plain page is the source.
    const page = await newPage();
    await page.goto(server.applyUrl(c.vendor, 'standard'));
    schema = c.adapter.parseForm(await createPlaywrightDriver(page).snapshot());
    await page.context().close();
  }
  return c.adapter.plan(schema, c.profile.contextFor(schema));
}

/** Records every call that could change the page, with its target. */
function counting(driver: BrowserDriver) {
  const calls: string[] = [];
  const wrap =
    <A extends unknown[]>(name: string, fn: (...a: A) => Promise<void>) =>
    (...a: A): Promise<void> => {
      calls.push(`${name}:${String(a[0])}`);
      return fn(...a);
    };
  const d: BrowserDriver = {
    runtime: driver.runtime,
    snapshot: () => driver.snapshot(),
    typeText: wrap('typeText', (s: string, v: string) => driver.typeText(s, v)),
    selectOption: wrap('selectOption', (s: string, l: string) => driver.selectOption(s, l)),
    setChecked: wrap('setChecked', (s: string, v: boolean) => driver.setChecked(s, v)),
    setFile: wrap('setFile', (s: string, f: Parameters<BrowserDriver['setFile']>[1]) =>
      driver.setFile(s, f),
    ),
    click: wrap('click', (s: string) => driver.click(s)),
    screenshot: (m) => driver.screenshot(m),
  };
  return { driver: d, calls };
}

const outcomes = (c: Case) =>
  server.store
    .list()
    .filter((s) => s.vendor === c.vendor)
    .map((s) => `${s.challenge}:${s.outcome}`);

describe.each(CASES)('$vendor bot checks (T-954)', (c) => {
  const url = (flag: string) => `${server.applyUrl(c.vendor, 'standard')}?challenge=${flag}`;

  it('T-954 AC 1: the invisible check is passive and the widget is interactive', async () => {
    const page = await newPage();
    const driver = createPlaywrightDriver(page);
    await page.goto(url('captcha-passive'));
    const passive = await driver.snapshot();
    expect(detectChallenges(passive).map((x) => [x.kind, x.class])).toContainEqual([
      c.check,
      'passive',
    ]);
    expect(detectChallenges(passive).every((x) => x.class === 'passive')).toBe(true);
    // The token field is seen by name only; the snapshot never reports whether it holds a value.
    for (const t of passive.controls.filter((x) => x.name === c.token)) expect(t.empty).toBe(true);
    await page.goto(url('captcha-visible'));
    expect(detectChallenges(await driver.snapshot()).map((x) => [x.kind, x.class])).toContainEqual([
      c.check,
      'interactive',
    ]);
    await page.context().close();
  });

  it('T-954 AC 2, T-889 AC 5: switch off, the passive page is refused with no action, as today', async () => {
    server.store.clear();
    const plan = await planFor(c);
    for (const open of [undefined, false]) {
      const page = await newPage();
      await page.goto(url('captcha-passive'));
      const { driver, calls } = counting(createPlaywrightDriver(page));
      const fill = await c.adapter.fill(driver, plan, {
        traceId: 't',
        loadFile: c.profile.loadFile,
      });
      expect(fill.status).toBe('needs_you');
      // Even a caller that asks gets nothing past a closed gate.
      const submitted = await c.adapter.submit(driver, gateWith(open), {
        applicationId: 'app-off',
        traceId: 't',
        passiveChecksOpen: true,
      });
      expect(submitted).toMatchObject({ status: 'needs_you', afterSubmit: false });
      expect(calls).toEqual([]);
      await page.context().close();
    }
    expect(outcomes(c)).toEqual([]);
  });

  it('switch on: fills and submits past the passive check without touching it', async () => {
    server.store.clear();
    const plan = await planFor(c);
    const page = await newPage();
    await page.goto(url('captcha-passive'));
    const { driver, calls } = counting(createPlaywrightDriver(page));
    const deps = { traceId: 't', loadFile: c.profile.loadFile, passiveChecksOpen: true };
    expect((await c.adapter.fill(driver, plan, deps)).status).toBe('filled');
    const submitted = await c.adapter.submit(driver, gateWith(true), {
      applicationId: 'app-on',
      traceId: 't',
      passiveChecksOpen: true,
    });
    expect(submitted).toMatchObject({ status: 'submitted', mode: 'fixture' });
    expect(calls.filter((x) => x.includes('captcha') || x.includes('turnstile'))).toEqual([]);
    expect(calls.filter((x) => x.startsWith('click:')).length).toBeGreaterThanOrEqual(1);
    expect(outcomes(c)).toEqual(['captcha-passive:accepted']);
    await page.context().close();
  });

  it('switch on: a visible widget still stops before any action', async () => {
    server.store.clear();
    const plan = await planFor(c);
    const page = await newPage();
    await page.goto(url('captcha-visible'));
    const { driver, calls } = counting(createPlaywrightDriver(page));
    const deps = { traceId: 't', loadFile: c.profile.loadFile, passiveChecksOpen: true };
    expect((await c.adapter.fill(driver, plan, deps)).status).toBe('needs_you');
    const submitted = await c.adapter.submit(driver, gateWith(true), {
      applicationId: 'app-vis',
      traceId: 't',
      passiveChecksOpen: true,
    });
    expect(submitted).toMatchObject({ status: 'needs_you', afterSubmit: false });
    expect(calls).toEqual([]);
    expect(outcomes(c)).toEqual([]);
    await page.context().close();
  });

  it('T-954 AC 3: a check that turns into a puzzle on submit ends in needs_you after one click', async () => {
    server.store.clear();
    const plan = await planFor(c);
    const page = await newPage();
    await page.goto(url('captcha'));
    const { driver, calls } = counting(createPlaywrightDriver(page));
    const deps = { traceId: 't', loadFile: c.profile.loadFile, passiveChecksOpen: true };
    const startsPassive = detectChallenges(await driver.snapshot()).every(
      (x) => x.class === 'passive',
    );
    // Greenhouse and Ashby start with reCAPTCHA's invisible badge; Lever shows hCaptcha's box.
    expect(startsPassive).toBe(c.check === 'recaptcha');
    const fill = await c.adapter.fill(driver, plan, deps);
    const submitted = await c.adapter.submit(driver, gateWith(true), {
      applicationId: 'app-esc',
      traceId: 't',
      passiveChecksOpen: true,
    });
    if (startsPassive) {
      expect(fill.status).toBe('filled');
      expect(submitted).toMatchObject({ status: 'needs_you', afterSubmit: true });
      const afterFill = calls.length;
      // Nothing more on the page: another fill or submit stops before acting.
      expect((await c.adapter.fill(driver, plan, deps)).status).toBe('needs_you');
      expect(
        await c.adapter.submit(driver, gateWith(true), {
          applicationId: 'app-esc',
          traceId: 't',
          passiveChecksOpen: true,
        }),
      ).toMatchObject({ status: 'needs_you', afterSubmit: false });
      expect(calls.length).toBe(afterFill);
      expect(outcomes(c)).toEqual(['captcha:blocked_challenge']);
    } else {
      // This vendor shows its widget from the start: stopped before any action.
      expect(fill.status).toBe('needs_you');
      expect(submitted).toMatchObject({ status: 'needs_you', afterSubmit: false });
      expect(calls).toEqual([]);
      expect(outcomes(c)).toEqual([]);
    }
    await page.context().close();
  });
});
