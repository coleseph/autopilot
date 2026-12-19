/**
 * Ashby adapter against the fake Ashby site (T-007). Never leaves loopback: the route
 * guard (T-008) is installed on every context, and the SubmitGate runs as non-prod, whose only
 * "yes" is a loopback fixture host.
 *
 * AC1 every non-challenge variant fills and submits correctly (Ashby has no schema API: DOM only)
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
import { ashby } from './index.js';
import { contextFor, FILES, loadFile, PDF_BYTES, S3_VALUES, TYPED_VALUES } from './e2e/profile.js';

/** Narrows away null/undefined; fails the test instead of a non-null assertion. */
function must<T>(v: T | null | undefined, what = 'value'): T {
  if (v === null || v === undefined) throw new Error(`missing ${what}`);
  return v;
}

const quiet: GuardLogger = { info: () => undefined, warn: () => undefined };
const gate = createSubmitGate({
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
  await page.goto(server.applyUrl('ashby', variant));
  const schema = ashby.parseForm(await createPlaywrightDriver(page).snapshot());
  await page.context().close();
  expect(schema.fields.length).toBeGreaterThan(0);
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
  const list = server.store.list().filter((s) => s.vendor === 'ashby' && s.variantId === variant);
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

describe('ashby: detection and schemas', () => {
  const id = '3f2a9c1e-5b7d-4e8a-9c0d-1a2b3c4d5e6f';
  it('detects real boards and the fixture, nothing else', () => {
    const real = ashby.detect(new URL(`https://jobs.ashbyhq.com/acme/${id}/application`));
    expect(real?.board).toBe('acme');
    expect(real?.apiBase).toBe('https://api.ashbyhq.com/posting-api/job-board');
    expect(ashby.detect(new URL(`https://jobs.ashbyhq.com/acme/${id}`))?.jobId).toBe(id);
    expect(ashby.detect(new URL(`http://jobs.ashbyhq.com/acme/${id}`))).toBeNull();
    expect(ashby.detect(new URL(`https://evil.example/acme/${id}`))).toBeNull();
    expect(ashby.detect(new URL(`https://jobs.ashbyhq.com.evil.example/acme/${id}`))).toBeNull();
    expect(ashby.detect(new URL('https://jobs.lever.co/acme/123'))).toBeNull();
    expect(ashby.detect(new URL(server.applyUrl('ashby', 'standard')))).not.toBeNull();
  });

  it('has no schema API: fetchSchema is null so the DOM is the source', async () => {
    const match = must(ashby.detect(new URL(server.applyUrl('ashby', 'standard'))));
    expect(
      await ashby.fetchSchema(match, () => Promise.reject(new Error('no network'))),
    ).toBeNull();
  });

  it('a closed job has no form', async () => {
    const page = await newPage();
    await page.goto(server.applyUrl('ashby', 'job-closed'));
    expect(ashby.parseForm(await createPlaywrightDriver(page).snapshot()).fields).toEqual([]);
    await page.context().close();
  });

  it.each(FILLABLE)(
    '%s: DOM schema carries no values, before or after filling',
    async (variant) => {
      const page = await newPage();
      await page.goto(server.applyUrl('ashby', variant));
      const driver = createPlaywrightDriver(page);
      const schema = ashby.parseForm(await driver.snapshot());
      expect(new Set(schema.fields.map((f) => f.signature)).size).toBe(schema.fields.length);
      const plan = ashby.plan(schema, contextFor(schema));
      await ashby.fill(driver, plan, { traceId: 't', loadFile });
      const snap = await driver.snapshot();
      const blob = JSON.stringify([snap, ashby.parseForm(snap)]);
      for (const v of TYPED_VALUES) expect(blob).not.toContain(v);
      await page.context().close();
    },
  );
});

describe('ashby: fill and submit (AC1)', () => {
  it.each(FILLABLE)('%s', async (variant) => {
    const schema = await domSchema(variant);
    const plan = ashby.plan(schema, contextFor(schema));
    expect(plan.complete, JSON.stringify(plan.needsYou)).toBe(true);
    const page = await newPage();
    await page.goto(server.applyUrl('ashby', variant));
    const driver = createPlaywrightDriver(page);
    const shots: Uint8Array[] = [];
    const result = await ashby.fill(driver, plan, {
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
    expect(await ashby.verify(driver)).toEqual([]);

    const submitted = await ashby.submit(driver, gate, {
      applicationId: `app-${variant}`,
      traceId: 't',
    });
    expect(submitted).toMatchObject({ status: 'submitted', mode: 'fixture' });
    const sub = must(lastSubmission(variant));
    expect(sub.outcome).toBe('accepted');
    expect(sub.values._systemfield_name).toBe('Ada Lovelace');
    expect(sub.values._systemfield_email).toBe('ada@example.com');
    expect(sub.files._systemfield_resume?.size).toBe(PDF_BYTES.length);
    await page.context().close();
  });

  it('eeoc and demographics: S3 answers are never filled (no exact intent) and are masked', async () => {
    const schema = await domSchema('demographics');
    const plan = contextPlan(schema);
    const s3 = schema.fields.filter((f) => f.sensitivity === 'S3');
    expect(s3.length).toBe(6);
    for (const f of s3) {
      expect(plan.ops.some((o) => o.signature === f.signature)).toBe(false);
      expect(plan.needsYou.find((n) => n.signature === f.signature)?.reason).toBe('s3_not_exact');
    }
    const page = await newPage();
    await page.goto(server.applyUrl('ashby', 'demographics'));
    const driver = createPlaywrightDriver(page);
    const form = ashby.parseForm(await driver.snapshot());
    const masks = maskSelectors(form, plan);
    expect(masks.length).toBeGreaterThan(0);
    const result = await ashby.fill(driver, plan, { traceId: 't', loadFile });
    expect(result.status).toBe('filled');
    await ashby.submit(driver, gate, { applicationId: 'app-eeo', traceId: 't' });
    const sub = must(lastSubmission('demographics'));
    const blob = JSON.stringify(sub.values);
    for (const v of S3_VALUES) expect(blob).not.toContain(v);
    await page.context().close();
  });
});

function contextPlan(schema: FormSchema) {
  return ashby.plan(schema, contextFor(schema));
}

describe('ashby: challenges abort to needs-you without interacting (AC2)', () => {
  it.each([
    ['challenge-captcha', '', 'recaptcha'],
    ['challenge-login', '', 'login_wall'],
    ['standard', '?challenge=captcha', 'recaptcha'],
    ['standard', '?challenge=login', 'login_wall'],
  ])('%s%s -> %s before any action', async (variant, qs, kind) => {
    const schema = await domSchema('standard');
    const plan = ashby.plan(schema, contextFor(schema));
    const page = await newPage();
    await page.goto(server.applyUrl('ashby', variant) + qs);
    const { driver, calls } = counting(createPlaywrightDriver(page));
    const result = await ashby.fill(driver, plan, { traceId: 't', loadFile });
    expect(result.status).toBe('needs_you');
    if (result.status === 'needs_you') expect(result.challenges.map((c) => c.kind)).toContain(kind);
    const submitted = await ashby.submit(driver, gate, {
      applicationId: 'app-ch',
      traceId: 't',
    });
    expect(submitted.status).toBe('needs_you');
    expect(calls).toEqual([]);
    await page.context().close();
  });

  it('challenge-email-code: stops at the code prompt and never types into it', async () => {
    const schema = await domSchema('challenge-email-code');
    const plan = ashby.plan(schema, contextFor(schema));
    const page = await newPage();
    await page.goto(server.applyUrl('ashby', 'challenge-email-code'));
    const { driver, calls } = counting(createPlaywrightDriver(page));
    expect((await ashby.fill(driver, plan, { traceId: 't', loadFile })).status).toBe('filled');
    const submitted = await ashby.submit(driver, gate, {
      applicationId: 'app-code',
      traceId: 't',
    });
    expect(submitted).toMatchObject({ status: 'needs_you', afterSubmit: true });
    if (submitted.status === 'needs_you')
      expect(submitted.challenges.map((c) => c.kind)).toContain('email_code');
    const callsAtCode = calls.length;
    // Anything after this point must not touch the page.
    expect((await ashby.fill(driver, plan, { traceId: 't', loadFile })).status).toBe('needs_you');
    expect(calls.length).toBe(callsAtCode);
    expect(await page.inputValue('#security-code')).toBe('');
    expect(lastSubmission('challenge-email-code')?.outcome).toBe('blocked_challenge');
    await page.context().close();
  });
});

describe('ashby: same plan in both drivers (AC3)', () => {
  async function runDom(variant: string, plan: FillPlan) {
    const page = await newPage();
    await page.goto(server.applyUrl('ashby', variant));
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
    const plan = ashby.plan(schema, contextFor(schema));

    const pwPage = await newPage();
    await pwPage.goto(server.applyUrl('ashby', variant));
    const pw = createPlaywrightDriver(pwPage);
    const pwFill = await ashby.fill(pw, plan, { traceId: 'pw', loadFile });
    expect(pwFill.status).toBe('filled');
    expect(await ashby.submit(pw, gate, { applicationId: 'pw', traceId: 'pw' })).toMatchObject({
      status: 'submitted',
    });
    const viaPlaywright = must(lastSubmission(variant));

    const { page, result } = await runDom(variant, plan);
    expect(result.status).toBe('filled');
    expect([...result.filled].sort()).toEqual([...pwFill.filled].sort());
    // Submit is not the extension's job (One-tap); Playwright clicks it for the comparison.
    expect(
      await ashby.submit(createPlaywrightDriver(page), gate, {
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

describe('ashby: only reviewed, visible, unambiguous fields are filled (S1)', () => {
  it('skips a hidden honeypot and a duplicated field', async () => {
    const schema = await domSchema('standard');
    const page = await newPage();
    await page.goto(server.applyUrl('ashby', 'standard'));
    await page.evaluate(() => {
      const form = document.querySelector('#ashby-application-form');
      if (form === null) throw new Error('no form');
      // A hidden field the plan names (same label as a real question) and a second last_name input.
      form.insertAdjacentHTML(
        'afterbegin',
        '<div style="position:absolute;left:-9999px;width:0;height:0;overflow:hidden">' +
          '<label for="hp">Referral code</label><input id="hp" name="hp_field" type="text"></div>' +
          '<input id="dup-email" name="_systemfield_email" type="email" aria-label="Email" style="opacity:0">',
      );
    });
    const driver = createPlaywrightDriver(page);
    const live = ashby.parseForm(await driver.snapshot());
    const hp = must(live.fields.find((f) => f.key === 'hp_field'));
    expect(hp.locator?.visible).toBe(false);
    // Build a plan that (wrongly) names the honeypot, as a tampered review might.
    const ctx = contextFor(schema);
    const plan = ashby.plan(schema, ctx);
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
    const result = await ashby.fill(driver, tampered, { traceId: 't', loadFile });
    expect(result.status).toBe('partial');
    if (result.status !== 'needs_you') {
      const reasons = Object.fromEntries(result.issues.map((i) => [i.signature, i.reason]));
      expect(reasons[hp.signature]).toBe('hidden_field');
      const email = must(live.fields.find((f) => f.key === '_systemfield_email'));
      expect(reasons[email.signature]).toBe('ambiguous_field');
    }
    expect(await page.inputValue('#hp')).toBe('');
    expect(await page.inputValue('#dup-email')).toBe('');
    await page.context().close();
  });
});
