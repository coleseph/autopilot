/**
 * Ashby adapter against the fake Ashby site (T-007). Never leaves loopback: the route guard (T-008)
 * is installed on every context, and the SubmitGate runs as non-prod, whose only "yes" is a
 * loopback fixture host. Ashby has no application-form API, so every plan is built from the live
 * page's DOM schema.
 *
 * AC1 every Ashby fixture variant passes: fillable variants fill and submit through the gate,
 *     challenge variants abort to needs-you without touching the page, the closed job has no form
 * S1  hidden and duplicate fields are never filled; DOM schemas carry no values
 * S2  UUID-named EEO and demographic questions are classed S3 by label and never filled
 * S3  the same FillPlan executes in the Playwright and DOM drivers with identical submissions
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { build } from 'esbuild';
import { chromium, type Browser, type Page } from 'playwright';
import { fileURLToPath } from 'node:url';
import {
  createPlaywrightDriver,
  createSubmitGate,
  installRouteGuard,
  type BrowserDriver,
  type FillPlan,
  type FormSchema,
  type GuardLogger,
} from '@autopilot/ats-core';
import { startFixtureServer, type FixtureServer } from '@autopilot/fixtures-ats';
import { ashby } from './index.js';
import { contextFor, FILES, loadFile, PDF_BYTES, S3_VALUES, TYPED_VALUES } from './e2e/profile.js';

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

/** Opens a variant and parses its live form (Ashby's only schema source). */
async function open(variant: string, qs = '') {
  const page = await newPage();
  await page.goto(server.applyUrl('ashby', variant) + qs);
  const driver = createPlaywrightDriver(page);
  const schema: FormSchema = ashby.parseForm(await driver.snapshot());
  return { page, driver, schema };
}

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

describe('ashby: detection and schema', () => {
  const id = '0f6c1c3e-6a55-4b0e-9c3c-2f1a7a9e4d21';

  it('detects real job pages and the fixture, nothing else', () => {
    const m = ashby.detect(new URL(`https://jobs.ashbyhq.com/acme/${id}`));
    expect(m).toMatchObject({
      ats: 'ashby',
      board: 'acme',
      jobId: id,
      applyUrl: `https://jobs.ashbyhq.com/acme/${id}/application`,
    });
    expect(ashby.detect(new URL(`https://jobs.ashbyhq.com/acme/${id}/application`))?.jobId).toBe(
      id,
    );
    expect(ashby.detect(new URL(`http://jobs.ashbyhq.com/acme/${id}`))).toBeNull();
    expect(ashby.detect(new URL(`https://jobs.ashbyhq.com/acme/not-a-uuid`))).toBeNull();
    expect(ashby.detect(new URL(`https://jobs.ashbyhq.com/acme/${id}/other`))).toBeNull();
    expect(ashby.detect(new URL(`https://evil.example/acme/${id}`))).toBeNull();
    expect(ashby.detect(new URL('https://boards.greenhouse.io/acme/jobs/123'))).toBeNull();
    expect(ashby.detect(new URL(server.applyUrl('ashby', 'minimal')))?.ats).toBe('ashby');
  });

  it('has no API schema and makes no request', async () => {
    const match = must(ashby.detect(new URL(server.applyUrl('ashby', 'minimal'))));
    let calls = 0;
    const http = () => {
      calls += 1;
      return Promise.resolve({ status: 500, json: null });
    };
    expect(await ashby.fetchSchema(match, http)).toBeNull();
    expect(calls).toBe(0);
  });

  it('job-closed: the page has no form, so nothing is planned', async () => {
    const { page, schema } = await open('job-closed');
    expect(schema.fields).toEqual([]);
    await page.context().close();
  });

  it('keys system fields by name and classes EEO and demographic questions as S3', async () => {
    const { page, schema } = await open('kitchen-sink');
    const byKey = new Map(schema.fields.map((f) => [f.key, f]));
    expect(byKey.get('_systemfield_name')).toMatchObject({ knownIntent: 'legal_name' });
    expect(byKey.get('_systemfield_email')).toMatchObject({ knownIntent: 'email' });
    expect(byKey.get('_systemfield_resume')).toMatchObject({ family: 'file' });
    const s3 = schema.fields.filter((f) => f.sensitivity === 'S3').map((f) => f.label);
    expect(s3.sort()).toEqual([
      'Disability status',
      'Gender',
      'Pronouns',
      'Race',
      'Sexual orientation',
      'Veteran status',
    ]);
    for (const f of schema.fields.filter((x) => x.sensitivity === 'S3'))
      expect(f.knownIntent).toBeUndefined();
    expect(schema.fields.filter((f) => f.section === 'consent')).toHaveLength(2);
    await page.context().close();
  });
});

describe('ashby: fill and submit (AC1)', () => {
  it.each(FILLABLE)('%s', async (variant) => {
    const { page, driver, schema } = await open(variant);
    const plan = ashby.plan(schema, contextFor(schema));
    expect(plan.complete, JSON.stringify(plan.needsYou)).toBe(true);
    const shots: Uint8Array[] = [];
    const result = await ashby.fill(driver, plan, {
      traceId: `e2e-${variant}`,
      loadFile,
      screenshots: true,
      onScreenshot: (_l, b) => shots.push(b),
    });
    expect(result.status, JSON.stringify(result)).toBe('filled');
    expect(shots.length).toBe(2);
    const trace = JSON.stringify(result.trace);
    for (const v of [...TYPED_VALUES, ...S3_VALUES]) expect(trace).not.toContain(v);
    // The live DOM schema still carries none of the typed values.
    const blob = JSON.stringify([
      await driver.snapshot(),
      ashby.parseForm(await driver.snapshot()),
    ]);
    for (const v of TYPED_VALUES) expect(blob).not.toContain(v);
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

  it('demographics: S3 questions go to needs-you and are submitted blank', async () => {
    const { page, driver, schema } = await open('demographics');
    const plan = ashby.plan(schema, contextFor(schema));
    const s3 = schema.fields.filter((f) => f.sensitivity === 'S3');
    expect(s3.length).toBe(6);
    // Never filled; the ones the profile can answer by label are sent to needs-you as non-exact.
    for (const f of s3) expect(plan.ops.some((o) => o.signature === f.signature)).toBe(false);
    const answered = s3.filter((f) => ['Sexual orientation', 'Pronouns'].includes(f.label));
    expect(answered).toHaveLength(2);
    for (const f of answered)
      expect(plan.needsYou.find((n) => n.signature === f.signature)?.reason).toBe('s3_not_exact');
    expect((await ashby.fill(driver, plan, { traceId: 't', loadFile })).status).toBe('filled');
    await ashby.submit(driver, gate, { applicationId: 'app-demo', traceId: 't' });
    const sub = must(lastSubmission('demographics'));
    for (const f of s3) {
      const v = sub.values[f.key];
      expect(v === undefined || v === '' || (Array.isArray(v) && v.length === 0), f.label).toBe(
        true,
      );
    }
    await page.context().close();
  });
});

describe('ashby: challenges abort to needs-you without interacting (AC1)', () => {
  it.each([
    ['challenge-captcha', '', 'recaptcha'],
    ['challenge-login', '', 'login_wall'],
    ['standard', '?challenge=captcha', 'recaptcha'],
    ['standard', '?challenge=login', 'login_wall'],
  ])('%s%s -> %s before any action', async (variant, qs, kind) => {
    const planned = await open('standard');
    const plan = ashby.plan(planned.schema, contextFor(planned.schema));
    await planned.page.context().close();
    const page = await newPage();
    await page.goto(server.applyUrl('ashby', variant) + qs);
    const { driver, calls } = counting(createPlaywrightDriver(page));
    const result = await ashby.fill(driver, plan, { traceId: 't', loadFile });
    expect(result.status).toBe('needs_you');
    if (result.status === 'needs_you') expect(result.challenges.map((c) => c.kind)).toContain(kind);
    const submitted = await ashby.submit(driver, gate, { applicationId: 'app-ch', traceId: 't' });
    expect(submitted.status).toBe('needs_you');
    expect(calls).toEqual([]);
    await page.context().close();
  });

  it('challenge-email-code: stops at the code prompt and never types into it', async () => {
    const { page, schema } = await open('challenge-email-code');
    const plan = ashby.plan(schema, contextFor(schema));
    const { driver, calls } = counting(createPlaywrightDriver(page));
    expect((await ashby.fill(driver, plan, { traceId: 't', loadFile })).status).toBe('filled');
    const submitted = await ashby.submit(driver, gate, { applicationId: 'app-code', traceId: 't' });
    expect(submitted).toMatchObject({ status: 'needs_you', afterSubmit: true });
    if (submitted.status === 'needs_you')
      expect(submitted.challenges.map((c) => c.kind)).toContain('email_code');
    const callsAtCode = calls.length;
    expect((await ashby.fill(driver, plan, { traceId: 't', loadFile })).status).toBe('needs_you');
    expect(calls.length).toBe(callsAtCode);
    expect(await page.inputValue('#security-code')).toBe('');
    expect(lastSubmission('challenge-email-code')?.outcome).toBe('blocked_challenge');
    await page.context().close();
  });
});

describe('ashby: same plan in both drivers (S3)', () => {
  it.each(['kitchen-sink', 'multi-page', 'file-upload'])('%s', async (variant) => {
    const pw = await open(variant);
    const plan = ashby.plan(pw.schema, contextFor(pw.schema));
    const pwFill = await ashby.fill(pw.driver, plan, { traceId: 'pw', loadFile });
    expect(pwFill.status).toBe('filled');
    expect(
      await ashby.submit(pw.driver, gate, { applicationId: 'pw', traceId: 'pw' }),
    ).toMatchObject({ status: 'submitted' });
    const viaPlaywright = must(lastSubmission(variant));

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
        const fill = window.__autopilotAshbyFill;
        if (fill === undefined) throw new Error('bundle not loaded');
        return fill(p, f);
      },
      [plan, files] as const,
    )) as { status: string; filled: string[] };
    expect(result.status).toBe('filled');
    expect([...result.filled].sort()).toEqual([...pwFill.filled].sort());
    expect(
      await ashby.submit(createPlaywrightDriver(page), gate, {
        applicationId: 'dom',
        traceId: 'dom',
      }),
    ).toMatchObject({ status: 'submitted' });
    const viaDom = must(lastSubmission(variant));
    expect(viaDom.id).not.toBe(viaPlaywright.id);
    expect(viaDom.values).toEqual(viaPlaywright.values);
    expect(viaDom.files).toEqual(viaPlaywright.files);
    await pw.page.context().close();
    await page.context().close();
  });
});

describe('ashby: only reviewed, visible, unambiguous fields are filled (S1)', () => {
  it('skips a hidden honeypot and a duplicated field', async () => {
    const { page, driver, schema } = await open('standard');
    await page.evaluate(() => {
      const form = document.querySelector('#ashby-application-form');
      if (form === null) throw new Error('no form');
      form.insertAdjacentHTML(
        'afterbegin',
        '<div style="position:absolute;left:-9999px;width:0;height:0;overflow:hidden">' +
          '<label for="hp">Referral code</label><input id="hp" name="hp-field" type="text"></div>' +
          '<input name="_systemfield_email" type="email" aria-label="Email" style="opacity:0">',
      );
    });
    const live = ashby.parseForm(await driver.snapshot());
    const hp = must(live.fields.find((f) => f.key === 'hp-field'));
    expect(hp.locator?.visible).toBe(false);
    const plan = ashby.plan(schema, contextFor(schema));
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
    await page.context().close();
  });
});
