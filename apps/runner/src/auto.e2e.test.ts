/**
 * T-409 runner entrypoint logic against the fake Greenhouse site (T-007) in real Chromium, with an
 * in-memory attempt API. Never leaves loopback. Proves: fillable variants submit in fixture mode
 * after the click gate says yes; a refused click gate means nothing is submitted; challenge
 * variants make zero page actions (AC 1); the report carries counts and enums only; a request
 * off the pinned host is blocked in a prod-shaped context.
 */
import { greenhouse, lever, ashby } from '@autopilot/ats-adapters';
import { type BrowserDriver, type FormSchema } from '@autopilot/ats-core';
import type { AutoAttemptResultBody, AutoBundle } from '@autopilot/contracts';
import { startFixtureServer, type FixtureServer } from '@autopilot/fixtures-ats';
import { chromium, type Browser } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { contextFor, PDF_BYTES, S3_VALUES, TYPED_VALUES } from '@autopilot/ats-adapters/testing';
import type { AttemptApi, IntentDecision } from './api.js';
import { opener, prodRequestAllowed } from './browser.js';
import { runAttempt, type OpenedPage } from './run.js';

const deployment = { env: 'test', isProd: false, reasons: ['e2e'] } as const;
const quiet = { info: () => undefined, warn: () => undefined };
let server: FixtureServer;
let browser: Browser;

const http = async (url: string) => {
  const res = await fetch(url);
  return { status: res.status, json: res.status === 200 ? ((await res.json()) as unknown) : null };
};

async function bundleFor(variant: string, qs = ''): Promise<AutoBundle> {
  const url = server.applyUrl('greenhouse', variant);
  const match = greenhouse.detect(new URL(url));
  const schema = (await greenhouse.fetchSchema(match as never, http)) as FormSchema;
  const plan = greenhouse.plan(schema, contextFor(schema));
  const files = plan.ops.flatMap((op) =>
    op.kind === 'attach'
      ? [
          {
            ref: op.signature,
            name: op.file.name,
            mimeType: op.file.mimeType,
            contentBase64: Buffer.from(PDF_BYTES).toString('base64'),
          },
        ]
      : [],
  );
  const applyUrl = url + qs;
  return {
    attemptId: '01a29056-4fd9-71e7-93c9-bf0b9ef80c77',
    applicationId: '01a29056-4fc9-7437-af0a-45c8c0514497',
    ats: 'greenhouse',
    applyUrl,
    targetHost: new URL(applyUrl).host,
    traceId: 'trace-e2e',
    plan: plan as unknown as Record<string, unknown>,
    files,
  };
}

function fakeApi(bundle: AutoBundle, intent: IntentDecision) {
  const log: string[] = [];
  let reported: AutoAttemptResultBody | null = null;
  const api: AttemptApi = {
    bundle: () => {
      log.push('bundle');
      return Promise.resolve(bundle);
    },
    submitIntent: () => {
      log.push('intent');
      return Promise.resolve(intent);
    },
    result: (body) => {
      log.push('result');
      reported = body;
      return Promise.resolve();
    },
  };
  return { api, log, reported: () => reported };
}

/** Counts every call that could change the page. */
function counting(open: ReturnType<typeof opener>) {
  const calls: string[] = [];
  const wrapped = async (url: string, host: string): Promise<OpenedPage> => {
    const page = await open(url, host);
    const d = page.driver;
    const wrap =
      <A extends unknown[], R>(name: string, fn: (...a: A) => Promise<R>) =>
      (...a: A): Promise<R> => {
        calls.push(name);
        return fn(...a);
      };
    const driver: BrowserDriver = {
      runtime: d.runtime,
      snapshot: () => d.snapshot(),
      typeText: wrap('typeText', (s: string, v: string) => d.typeText(s, v)),
      selectOption: wrap('selectOption', (s: string, l: string) => d.selectOption(s, l)),
      setChecked: wrap('setChecked', (s: string, c: boolean) => d.setChecked(s, c)),
      setFile: wrap('setFile', (s: string, f: Parameters<BrowserDriver['setFile']>[1]) =>
        d.setFile(s, f),
      ),
      click: wrap('click', (s: string) => d.click(s)),
      screenshot: (m) => d.screenshot(m),
    };
    return { ...page, driver };
  };
  return { open: wrapped, calls };
}

const adapters = { greenhouse, lever, ashby };

beforeAll(async () => {
  server = await startFixtureServer();
  browser = await chromium.launch();
});
afterAll(async () => {
  await browser.close();
  await server.close();
});

describe('T-409 runner (fixture, ENV=test)', () => {
  it.each(['minimal', 'standard', 'file-upload', 'multi-page'])(
    '%s: asks the click gate, submits in fixture mode, reports counts only',
    async (variant) => {
      const fake = fakeApi(await bundleFor(variant), { allowed: true, policyVersion: 'lane-v1' });
      const { result: out } = await runAttempt({
        api: fake.api,
        adapters,
        open: opener(browser, { deployment, logger: quiet }),
        deployment,
        logger: quiet,
      });
      expect(out.outcome).toBe('submitted');
      expect(fake.log).toEqual(['bundle', 'intent', 'result']);
      const blob = JSON.stringify(fake.reported());
      for (const v of [...TYPED_VALUES, ...S3_VALUES]) expect(blob).not.toContain(v);
      expect(Object.keys(out).sort()).toEqual(
        ['challenge', 'endHost', 'filled', 'issues', 'needsYou', 'outcome'].sort(),
      );
      const last = server.store
        .list()
        .filter((s) => s.variantId === variant)
        .at(-1);
      expect(last?.outcome).toBe('accepted');
    },
  );

  it('a refused click gate means nothing is submitted', async () => {
    const before = server.store.list().length;
    const fake = fakeApi(await bundleFor('standard'), { allowed: false, reason: 'kill_switch' });
    const { result: out } = await runAttempt({
      api: fake.api,
      adapters,
      open: opener(browser, { deployment, logger: quiet }),
      deployment,
      logger: quiet,
    });
    expect(out.outcome).toBe('refused');
    expect(server.store.list().length).toBe(before);
  });

  it.each([
    ['challenge-captcha', ''],
    ['challenge-login', ''],
    ['standard', '?challenge=captcha'],
  ])('%s%s: zero page actions and no click gate request', async (variant, qs) => {
    const fake = fakeApi(await bundleFor(variant, qs), {
      allowed: true,
      policyVersion: 'lane-v1',
    });
    const c = counting(opener(browser, { deployment, logger: quiet }));
    const { result: out } = await runAttempt({
      api: fake.api,
      adapters,
      open: c.open,
      deployment,
      logger: quiet,
    });
    expect(out.outcome).toBe('challenge');
    expect(c.calls).toEqual([]);
    expect(fake.log).toEqual(['bundle', 'result']);
  });

  it('a challenge after the click is reported as a challenge, never typed into', async () => {
    const fake = fakeApi(await bundleFor('challenge-email-code'), {
      allowed: true,
      policyVersion: 'lane-v1',
    });
    const { result: out } = await runAttempt({
      api: fake.api,
      adapters,
      open: opener(browser, { deployment, logger: quiet }),
      deployment,
      logger: quiet,
    });
    expect(out).toMatchObject({ outcome: 'challenge', challenge: 'email_code' });
    expect(fake.log).toEqual(['bundle', 'intent', 'result']);
  });

  it('a bundle whose host disagrees with its URL is not trusted', async () => {
    const bundle = { ...(await bundleFor('standard')), targetHost: 'evil.example' };
    const fake = fakeApi(bundle, { allowed: true, policyVersion: 'lane-v1' });
    const { result: out } = await runAttempt({
      api: fake.api,
      adapters,
      open: opener(browser, { deployment }),
      deployment,
    });
    expect(out.outcome).toBe('aborted');
    expect(fake.log).toEqual(['bundle', 'result']);
  });

  it('a runner crash is reported as failed, once', async () => {
    const fake = fakeApi(await bundleFor('standard'), { allowed: true, policyVersion: 'lane-v1' });
    const { result: out } = await runAttempt({
      api: fake.api,
      adapters,
      open: () => Promise.reject(new Error('browser died')),
      deployment,
    });
    expect(out.outcome).toBe('failed');
    expect(fake.log.filter((l) => l === 'result')).toHaveLength(1);
  });
});

describe('prod request pin', () => {
  it('allows the target and vendor assets over https only', () => {
    const host = 'boards.greenhouse.io';
    expect(prodRequestAllowed('https://boards.greenhouse.io/acme/jobs/1', host)).toBe(true);
    expect(prodRequestAllowed('https://assets.greenhouse.io/x.js', host)).toBe(true);
    expect(prodRequestAllowed('http://boards.greenhouse.io/acme', host)).toBe(false);
    expect(prodRequestAllowed('https://evil.example/', host)).toBe(false);
    expect(prodRequestAllowed('https://greenhouse.io.evil.example/', host)).toBe(false);
    expect(prodRequestAllowed('not a url', host)).toBe(false);
  });
});

describe('report delivery', () => {
  it('says so when the final report did not land', async () => {
    const fake = fakeApi(await bundleFor('standard'), { allowed: true, policyVersion: 'lane-v1' });
    const api = { ...fake.api, result: () => Promise.reject(new Error('down')) };
    const { delivered } = await runAttempt({
      api,
      adapters,
      open: opener(browser, { deployment, logger: quiet }),
      deployment,
      logger: quiet,
    });
    expect(delivered).toBe(false);
  });
});
