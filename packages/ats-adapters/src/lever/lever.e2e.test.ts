/**
 * Lever adapter against the fake Lever site (T-007). Lever has no form API, so every schema here
 * comes from the page DOM. Never leaves loopback: the route
 * guard (T-008) is installed on every context, and the SubmitGate runs as non-prod, whose only
 * "yes" is a loopback fixture host.
 *
 * AC1 every non-challenge variant fills and submits correctly
 * AC2 every challenge variant aborts to needs-you without interacting
 * AC3 the same FillPlan executes in both drivers with identical results
 * S1 hidden and duplicate fields are never filled; S2 DOM schemas carry no values;
 * S3 S3 fields are masked in screenshots and absent from traces
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { build } from 'esbuild';
import { chromium, type Browser, type Page } from 'playwright';
import { fileURLToPath } from 'node:url';
import {
  createPlaywrightDriver,
  createSubmitGate,
  installRouteGuard,
  maskSelectors,
  type BrowserDriver,
  type FillPlan,
  type FormSchema,
  type GuardLogger,
} from '@autopilot/ats-core';
import { startFixtureServer, type FixtureServer } from '@autopilot/fixtures-ats';
import { lever } from './index.js';
import { contextFor, FILES, loadFile, PDF_BYTES, S3_VALUES, TYPED_VALUES } from './e2e/profile.js';

/** Narrows away null/undefined; fails the test instead of a non-null assertion. */
function must<T>(v: T | null | undefined, what = 'value'): T {
  if (v === null || v === undefined) throw new Error(`missing ${what}`);
  return v;
}

const quiet: GuardLogger = { info: () => undefined, warn: () => undefined };
const gate = createSubmitGate({
  approvalCheck: () => Promise.resolve({ covered: true }),
  autoKilled: () => Promise.resolve(false),
  laneRecheck: () => Promise.resolve({ lane: 'auto', policyVersion: 'e2e' }),
  deployment: { env: 'test', isProd: false, reasons: ['e2e'] },
  logger: quiet,
});

const FILLABLE = [
  'minimal',
  'standard',
  'custom-all-types',
  'work-auth',
  'eeoc',
  'demographics',
  'gdpr',
  'file-upload',
  'validation',
  'multi-page',
  'long-form',
  'compensation',
  'kitchen-sink',
];

let server: FixtureServer;
let browser: Browser;
let inPageBundle: string;

async function newPage(): Promise<Page> {
  const context = await browser.newContext();
  await installRouteGuard(context, { logger: quiet });
  return context.newPage();
}

async function domSchema(variant: string): Promise<FormSchema> {
  const page = await newPage();
  await page.goto(server.applyUrl('lever', variant));
  const schema = lever.parseForm(await createPlaywrightDriver(page).snapshot());
  await page.context().close();
  return schema;
}

/** Counts every call that could change the page. */
function counting(driver: BrowserDriver) {
  const calls: string[] = [];
  const wrap =
    <A extends unknown[], R>(name: string, fn: (...a: A) => Promise<R>) =>
    (...a: A): Promise<R> => {
      calls.push(name);
      return fn(...a);
    };
  const d: BrowserDriver = {
    runtime: driver.runtime,
    snapshot: () => driver.snapshot(),
    typeText: wrap('typeText', (s: string, v: string) => driver.typeText(s, v)),
    selectOption: wrap('selectOption', (s: string, l: string) => driver.selectOption(s, l)),
    setChecked: wrap('setChecked', (s: string, c: boolean) => driver.setChecked(s, c)),
    setFile: wrap('setFile', (s: string, f: Parameters<BrowserDriver['setFile']>[1]) =>
      driver.setFile(s, f),
    ),
    click: wrap('click', (s: string) => driver.click(s)),
    screenshot: (m) => driver.screenshot(m),
  };
  return { driver: d, calls };
}

function lastSubmission(variant: string) {
  const list = server.store.list().filter((s) => s.vendor === 'lever' && s.variantId === variant);
  return list[list.length - 1];
}

beforeAll(async () => {
  server = await startFixtureServer();
  browser = await chromium.launch();
  const out = await build({
    entryPoints: [fileURLToPath(new URL('./e2e/in-page.ts', import.meta.url))],
    bundle: true,
    format: 'iife',
    platform: 'browser',
    target: 'chrome120',
    write: false,
    logLevel: 'silent',
  });
  inPageBundle = must(out.outputFiles[0], 'bundle').text;
});

afterAll(async () => {
  await browser.close();
  await server.close();
});

describe('lever: detection and schemas', () => {
  const id = '547055f4-0353-4359-883e-e3cf74c17328';
  it('detects real boards and the fixture, nothing else', () => {
    expect(lever.detect(new URL(`https://jobs.lever.co/acme/${id}/apply`))?.apiBase).toBe(
      'https://api.lever.co/v0/postings',
    );
    expect(lever.detect(new URL(`https://jobs.lever.co/acme/${id}`))?.applyUrl).toBe(
      `https://jobs.lever.co/acme/${id}/apply`,
    );
    expect(lever.detect(new URL(`https://jobs.eu.lever.co/acme/${id}`))?.apiBase).toBe(
      'https://api.eu.lever.co/v0/postings',
    );
    expect(lever.detect(new URL(`http://jobs.lever.co/acme/${id}`))).toBeNull();
    expect(lever.detect(new URL(`https://evil.example/acme/${id}`))).toBeNull();
    expect(lever.detect(new URL(`https://jobs.lever.co/acme/${id}/other`))).toBeNull();
    expect(lever.detect(new URL('https://jobs.lever.co/acme/not-a-uuid'))).toBeNull();
    expect(lever.detect(new URL('https://boards.greenhouse.io/acme/jobs/123'))).toBeNull();
    const fx = lever.detect(new URL(server.applyUrl('lever', 'standard')));
    expect(fx).toMatchObject({ ats: 'lever', board: 'fixtureco' });
  });

  it('has no form API: fetchSchema returns null and the DOM is the source', async () => {
    const match = must(lever.detect(new URL(server.applyUrl('lever', 'standard'))));
    expect(
      await lever.fetchSchema(match, () => Promise.reject(new Error('no network'))),
    ).toBeNull();
    expect((await domSchema('standard')).source).toBe('dom');
  });

  it('job-closed: the page has no form, so the schema is empty', async () => {
    const page = await newPage();
    const res = await page.goto(server.applyUrl('lever', 'job-closed'));
    expect(res?.status()).toBe(404);
    expect(lever.parseForm(await createPlaywrightDriver(page).snapshot()).fields).toEqual([]);
    await page.context().close();
  });

  it.each(FILLABLE)(
    '%s: system names map to exact intents, DOM carries no values',
    async (variant) => {
      const schema = await domSchema(variant);
      expect(schema.fields.length).toBeGreaterThan(2);
      const keyed = (k: string) => schema.fields.find((f) => f.key === k);
      expect(keyed('name')?.knownIntent).toBe('full_name');
      expect(keyed('email')?.knownIntent).toBe('email');
      expect(keyed('resume')?.knownIntent).toBe('resume');
      expect(keyed('resume')?.family).toBe('file');
      for (const f of schema.fields) {
        expect(f.sensitivity).toBe(
          f.section === 'eeoc' || f.section === 'demographic' ? 'S3' : 'S1',
        );
      }
      const page = await newPage();
      await page.goto(server.applyUrl('lever', variant));
      const driver = createPlaywrightDriver(page);
      const plan = lever.plan(schema, contextFor(schema));
      await lever.fill(driver, plan, { traceId: 't', loadFile });
      const snap = await driver.snapshot();
      const blob = JSON.stringify([snap, lever.parseForm(snap)]);
      for (const v of TYPED_VALUES) expect(blob).not.toContain(v);
      await page.context().close();
    },
  );
});

describe('lever: fill and submit (AC1)', () => {
  it.each(FILLABLE)('%s', async (variant) => {
    const schema = await domSchema(variant);
    const plan = lever.plan(schema, contextFor(schema));
    expect(plan.complete, JSON.stringify(plan.needsYou)).toBe(true);
    const page = await newPage();
    await page.goto(server.applyUrl('lever', variant));
    const driver = createPlaywrightDriver(page);
    const shots: Uint8Array[] = [];
    const result = await lever.fill(driver, plan, {
      traceId: `e2e-${variant}`,
      loadFile,
      screenshots: true,
      onScreenshot: (_l, b) => shots.push(b),
    });
    expect(result.status, JSON.stringify(result)).toBe('filled');
    expect(shots.length).toBe(2);
    // No values in the trace, and no S3 answers (TM-RUN-04).
    const trace = JSON.stringify(result.trace);
    for (const v of [...TYPED_VALUES, ...S3_VALUES]) expect(trace).not.toContain(v);
    expect(await lever.verify(driver)).toEqual([]);

    const submitted = await lever.submit(driver, gate, {
      applicationId: `app-${variant}`,
      traceId: 't',
    });
    expect(submitted).toMatchObject({ status: 'submitted', mode: 'fixture' });
    const sub = must(lastSubmission(variant));
    expect(sub.outcome).toBe('accepted');
    expect(sub.values.name).toBe('Ada Lovelace');
    expect(sub.values.email).toBe('ada@example.com');
    expect(sub.files.resume?.size).toBe(PDF_BYTES.length);
    await page.context().close();
  });

  it('eeoc: S3 answers are filled only from exact intents and masked in screenshots', async () => {
    const schema = await domSchema('demographics');
    const plan = lever.plan(schema, contextFor(schema));
    // Demographic questions are only fuzzily mapped: needs-you, never filled.
    const demo = schema.fields.filter((f) => f.section === 'demographic').map((f) => f.signature);
    expect(demo.length).toBe(2);
    for (const s of demo) {
      expect(plan.ops.some((o) => o.signature === s)).toBe(false);
      expect(plan.needsYou.find((n) => n.signature === s)?.reason).toBe('s3_not_exact');
    }
    const page = await newPage();
    await page.goto(server.applyUrl('lever', 'demographics'));
    const driver = createPlaywrightDriver(page);
    const masks = maskSelectors(lever.parseForm(await driver.snapshot()), plan);
    expect(masks).toEqual(expect.arrayContaining(['#lever-eeo_gender', '#lever-eeo_race']));
    const result = await lever.fill(driver, plan, { traceId: 't', loadFile });
    expect(result.status).toBe('filled');
    await lever.submit(driver, gate, { applicationId: 'app-eeo', traceId: 't' });
    const sub = must(lastSubmission('demographics'));
    expect(sub.values['eeo[gender]']).toBe('Decline to self-identify');
    expect(sub.values['eeo[veteran]']).toBe('I am not a protected veteran');
    const demoValues = Object.entries(sub.values).filter(
      ([k]) => k === 'eeo[orientation]' || k === 'eeo[pronouns]',
    );
    for (const [, v] of demoValues)
      expect(v === '' || (Array.isArray(v) && v.length === 0)).toBe(true);
    await page.context().close();
  });
});

describe('lever: challenges abort to needs-you without interacting (AC2)', () => {
  it.each([
    ['challenge-captcha', '', 'hcaptcha'],
    ['challenge-login', '', 'login_wall'],
    ['standard', '?challenge=captcha', 'hcaptcha'],
    ['standard', '?challenge=login', 'login_wall'],
  ])('%s%s -> %s before any action', async (variant, qs, kind) => {
    const schema = await domSchema('standard');
    const plan = lever.plan(schema, contextFor(schema));
    const page = await newPage();
    await page.goto(server.applyUrl('lever', variant) + qs);
    const { driver, calls } = counting(createPlaywrightDriver(page));
    const result = await lever.fill(driver, plan, { traceId: 't', loadFile });
    expect(result.status).toBe('needs_you');
    if (result.status === 'needs_you') expect(result.challenges.map((c) => c.kind)).toContain(kind);
    const submitted = await lever.submit(driver, gate, {
      applicationId: 'app-ch',
      traceId: 't',
    });
    expect(submitted.status).toBe('needs_you');
    expect(calls).toEqual([]);
    await page.context().close();
  });

  it('challenge-email-code: stops at the code prompt and never types into it', async () => {
    const schema = await domSchema('challenge-email-code');
    const plan = lever.plan(schema, contextFor(schema));
    const page = await newPage();
    await page.goto(server.applyUrl('lever', 'challenge-email-code'));
    const { driver, calls } = counting(createPlaywrightDriver(page));
    expect((await lever.fill(driver, plan, { traceId: 't', loadFile })).status).toBe('filled');
    const submitted = await lever.submit(driver, gate, {
      applicationId: 'app-code',
      traceId: 't',
    });
    expect(submitted).toMatchObject({ status: 'needs_you', afterSubmit: true });
    if (submitted.status === 'needs_you')
      expect(submitted.challenges.map((c) => c.kind)).toContain('email_code');
    const callsAtCode = calls.length;
    // Anything after this point must not touch the page.
    expect((await lever.fill(driver, plan, { traceId: 't', loadFile })).status).toBe('needs_you');
    expect(calls.length).toBe(callsAtCode);
    expect(await page.inputValue('#security-code')).toBe('');
    expect(lastSubmission('challenge-email-code')?.outcome).toBe('blocked_challenge');
    await page.context().close();
  });
});

describe('lever: same plan in both drivers (AC3)', () => {
  async function runDom(variant: string, plan: FillPlan) {
    const page = await newPage();
    await page.goto(server.applyUrl('lever', variant));
    await page.addScriptTag({ content: inPageBundle });
    const files = Object.values(FILES).map((f) => ({
      fileId: f.fileId,
      name: f.name,
      mimeType: f.mimeType,
      base64: Buffer.from(PDF_BYTES).toString('base64'),
    }));
    const result = (await page.evaluate(
      ([p, f]) => {
        const fill = window.__autopilotFill;
        if (fill === undefined) throw new Error('bundle not loaded');
        return fill(p, f);
      },
      [plan, files] as const,
    )) as { status: string; filled: string[] };
    return { page, result };
  }

  it.each(['kitchen-sink', 'multi-page', 'file-upload'])('%s', async (variant) => {
    const schema = await domSchema(variant);
    const plan = lever.plan(schema, contextFor(schema));

    const pwPage = await newPage();
    await pwPage.goto(server.applyUrl('lever', variant));
    const pw = createPlaywrightDriver(pwPage);
    const pwFill = await lever.fill(pw, plan, { traceId: 'pw', loadFile });
    expect(pwFill.status).toBe('filled');
    expect(await lever.submit(pw, gate, { applicationId: 'pw', traceId: 'pw' })).toMatchObject({
      status: 'submitted',
    });
    const viaPlaywright = must(lastSubmission(variant));

    const { page, result } = await runDom(variant, plan);
    expect(result.status).toBe('filled');
    expect([...result.filled].sort()).toEqual([...pwFill.filled].sort());
    // Submit is not the extension's job (One-tap); Playwright clicks it for the comparison.
    expect(
      await lever.submit(createPlaywrightDriver(page), gate, {
        applicationId: 'dom',
        traceId: 'dom',
      }),
    ).toMatchObject({
      status: 'submitted',
    });
    const viaDom = must(lastSubmission(variant));
    expect(viaDom.id).not.toBe(viaPlaywright.id);
    expect(viaDom.values).toEqual(viaPlaywright.values);
    expect(viaDom.files).toEqual(viaPlaywright.files);
    await pwPage.context().close();
    await page.context().close();
  });
});

describe('lever: only reviewed, visible, unambiguous fields are filled (S1)', () => {
  it('skips a hidden honeypot and a duplicated field', async () => {
    const schema = await domSchema('standard');
    const page = await newPage();
    await page.goto(server.applyUrl('lever', 'standard'));
    await page.evaluate(() => {
      const form = document.querySelector('#application-form');
      if (form === null) throw new Error('no form');
      // A hidden field the plan names (same label as a real question) and a second last_name input.
      form.insertAdjacentHTML(
        'afterbegin',
        '<div style="position:absolute;left:-9999px;width:0;height:0;overflow:hidden">' +
          '<label for="hp">Referral code</label><input id="hp" name="question_999" type="text"></div>' +
          '<input name="name" type="text" aria-label="Full name" style="opacity:0">',
      );
    });
    const driver = createPlaywrightDriver(page);
    const live = lever.parseForm(await driver.snapshot());
    const hp = must(live.fields.find((f) => f.key === 'question_999'));
    expect(hp.locator?.visible).toBe(false);
    // Build a plan that (wrongly) names the honeypot, as a tampered review might.
    const ctx = contextFor(schema);
    const plan = lever.plan(schema, ctx);
    const tampered: FillPlan = {
      ...plan,
      ops: [
        ...plan.ops,
        {
          kind: 'type',
          signature: hp.signature,
          label: 'hp',
          value: 'x',
          sensitivity: 'S1',
          source: 'account',
          factIds: [],
        },
      ],
    };
    const result = await lever.fill(driver, tampered, { traceId: 't', loadFile });
    expect(result.status).toBe('partial');
    if (result.status !== 'needs_you') {
      const reasons = Object.fromEntries(result.issues.map((i) => [i.signature, i.reason]));
      expect(reasons[hp.signature]).toBe('hidden_field');
      const fullName = must(live.fields.find((f) => f.key === 'name'));
      expect(reasons[fullName.signature]).toBe('ambiguous_field');
    }
    expect(await page.inputValue('#hp')).toBe('');
    expect(await page.inputValue('#lever-full_name')).toBe('');
    await page.context().close();
  });
});
