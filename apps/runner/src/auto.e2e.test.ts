/**
 * T-409 runner entrypoint logic against the fake Greenhouse site (T-007) in real Chromium, with an
 * in-memory attempt API. Never leaves loopback. Proves: fillable variants submit in fixture mode
 * after the click gate says yes; a refused click gate means nothing is submitted; challenge
 * variants make zero page actions (AC 1); the report carries counts and enums only; a request
 * off the pinned host is blocked in a prod-shaped context.
 */
import { greenhouse, lever, ashby } from '@autopilot/ats-adapters';
import { type BrowserDriver } from '@autopilot/ats-core';
import { startFixtureServer, type FixtureServer } from '@autopilot/fixtures-ats';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { chromium, type Browser } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { S3_VALUES, TYPED_VALUES } from '@autopilot/ats-adapters/testing';
import { opener, prodRequestAllowed } from './browser.js';
import { runAttempt, type OpenedPage } from './run.js';
import { bundleFor, fakeApi } from './soak/fixture-bundle.js';

const deployment = { env: 'test', isProd: false, reasons: ['e2e'] } as const;
const quiet = { info: () => undefined, warn: () => undefined };
let server: FixtureServer;
let browser: Browser;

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
      const fake = fakeApi(await bundleFor(server, variant), {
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
    const fake = fakeApi(await bundleFor(server, 'standard'), {
      allowed: false,
      reason: 'kill_switch',
    });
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
    const fake = fakeApi(await bundleFor(server, variant, qs), {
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

  it.each([
    ['?refuse-email=@replies.example.test', 'submitted', true],
    ['', 'submitted', false],
    // Both addresses are refused: nothing is sent, and the person gets the form.
    ['?refuse-email=.test', 'aborted', true],
  ] as const)('T-1014: a form that refuses the reply address (%s)', async (qs, outcome, fell) => {
    const before = server.store.list().length;
    const made = await bundleFor(server, 'standard', qs);
    const plan = made.plan as { ops: { signature: string; label: string; value?: string }[] };
    const email = plan.ops.find((o) => /email/i.test(o.label));
    if (email === undefined) throw new Error('the form has no email field');
    email.value = 'jane.k7m2q9xa@replies.example.test';
    const fallbacks = [{ signature: email.signature, value: 'jane@plain.example.test' }];
    const fake = fakeApi({ ...made, fallbacks }, { allowed: true, policyVersion: 'lane-v1' });
    const { result: out } = await runAttempt({
      api: fake.api,
      adapters,
      open: opener(browser, { deployment, logger: quiet }),
      deployment,
      logger: quiet,
    });
    expect(out).toMatchObject({ outcome, ...(fell ? { plainAddressUsed: true } : {}) });
    expect('plainAddressUsed' in out).toBe(fell);
    expect(JSON.stringify(out)).not.toContain('jane');
    const sent = server.store.list().slice(before);
    expect(sent.map((s) => JSON.stringify(s).includes('jane@plain.example.test'))).toEqual(
      outcome === 'submitted' ? [fell] : [],
    );
  });

  it('a challenge after the click is reported as a challenge, never typed into', async () => {
    const fake = fakeApi(await bundleFor(server, 'challenge-email-code'), {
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

  it.each([
    ['a visible check', 'challenge-captcha'],
    ['a login page', 'challenge-login'],
  ])(
    'T-759 AC 4: %s ends the attempt with no action on the page and no request to click',
    async (_what, variant) => {
      const before = server.store.list().length;
      const fake = fakeApi(await bundleFor(server, variant), {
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
      expect(out.challenge).not.toBeNull();
      expect(c.calls).toEqual([]);
      expect(fake.log).toEqual(['bundle', 'result']);
      expect(server.store.list().length).toBe(before);
    },
  );

  it('T-759 AC 4: an emailed code after the click ends the attempt: the click is the last action on the page, and it is made once', async () => {
    const fake = fakeApi(await bundleFor(server, 'challenge-email-code'), {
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
    expect(out).toMatchObject({ outcome: 'challenge', challenge: 'email_code' });
    // Nothing is typed, chosen or clicked once the code page shows.
    expect(c.calls.at(-1)).toBe('click');
    expect(fake.log).toEqual(['bundle', 'intent', 'result']);
    expect(fake.log.filter((l) => l === 'intent')).toHaveLength(1);
  });

  it('a bundle whose host disagrees with its URL is not trusted', async () => {
    const bundle = { ...(await bundleFor(server, 'standard')), targetHost: 'evil.example' };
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
    const fake = fakeApi(await bundleFor(server, 'standard'), {
      allowed: true,
      policyVersion: 'lane-v1',
    });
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

describe('a bot check that could not load (ADR-0034, Security 2027-01-01 finding 1a)', () => {
  const page = (body: string) =>
    new Promise<{ url: string; close: () => void }>((resolve) => {
      const site = createServer((_req, res) => {
        res.setHeader('content-type', 'text/html');
        res.end(`<!doctype html><title>form</title><form><input name="email"></form>${body}`);
      });
      site.listen(0, '127.0.0.1', () => {
        const { port } = site.address() as AddressInfo;
        resolve({ url: `http://127.0.0.1:${String(port)}/`, close: () => site.close() });
      });
    });

  it('T-1022 AC 1: a page whose only trace of a check is a script we block is remembered as unclassified, by vendor name only', async () => {
    const site = await page(
      '<script src="https://www.google.com/recaptcha/api.js?render=k"></script>' +
        '<script src="https://js.hcaptcha.com/1/api.js"></script>',
    );
    const opened = await opener(browser, { deployment, logger: quiet })(site.url, '127.0.0.1');
    // The detectors see nothing on this page: without the memory it would read as no check.
    expect(await greenhouse.verify(opened.driver)).toEqual([]);
    expect([...opened.blockedChecks()].sort()).toEqual(['hcaptcha', 'recaptcha']);
    await opened.close();
    site.close();
  });

  it('a page that asks for no check, or for another blocked address, is not held back', async () => {
    const site = await page('<script src="https://www.google.com/maps/embed.js"></script>');
    const opened = await opener(browser, { deployment, logger: quiet })(site.url, '127.0.0.1');
    expect(opened.blockedChecks()).toEqual([]);
    await opened.close();
    site.close();
  });

  /** The real page and runner, with the check reported as blocked from the nth time it is asked. */
  const blockedFrom = (nth: number) => {
    const c = counting(opener(browser, { deployment, logger: quiet }));
    let asked = 0;
    const open = async (url: string, host: string): Promise<OpenedPage> => {
      const opened = await c.open(url, host);
      return { ...opened, blockedChecks: () => ((asked += 1) >= nth ? ['recaptcha'] : []) };
    };
    return { open, calls: c.calls };
  };

  it.each([
    ['when the page opens: no action on the page at all', 1],
    ['after the fill: nothing is asked of the click gate', 2],
    ['at the last look before the click: no permission is asked and nothing is clicked', 3],
  ])('T-1022 AC 1: the run stops %s', async (_when, nth) => {
    const fake = fakeApi(await bundleFor(server, 'standard'), {
      allowed: true,
      policyVersion: 'lane-v1',
    });
    const b = blockedFrom(nth);
    const before = server.store.list().length;
    const { result: out } = await runAttempt({
      api: fake.api,
      adapters,
      open: b.open,
      deployment,
      logger: quiet,
    });
    expect(out).toMatchObject({ outcome: 'challenge', challenge: 'captcha' });
    expect(fake.log).toEqual(['bundle', 'result']);
    if (nth === 1) expect(b.calls).toEqual([]);
    expect(server.store.list().length).toBe(before);
    // The report names no vendor, address or page text: counts and enums only.
    expect(JSON.stringify(fake.reported())).not.toMatch(/recaptcha|google/u);
  });
});

describe('a bot check blocked around the click (Security on #1079, R1 to R3)', () => {
  /** The real page and runner, with the check reported as blocked from the nth time it is asked. */
  const blockedFrom = (nth: number, deadButton: boolean) => {
    const c = counting(opener(browser, { deployment, logger: quiet }));
    let asked = 0;
    const open = async (url: string, host: string): Promise<OpenedPage> => {
      const opened = await c.open(url, host);
      // A dead button: the runner clicks, the page never answers, so nothing confirms the send.
      const driver = deadButton
        ? { ...opened.driver, click: () => Promise.resolve() }
        : opened.driver;
      return { ...opened, driver, blockedChecks: () => ((asked += 1) >= nth ? ['recaptcha'] : []) };
    };
    return { open, calls: c.calls };
  };
  const run = async (nth: number, deadButton = false) => {
    const fake = fakeApi(await bundleFor(server, 'standard'), {
      allowed: true,
      policyVersion: 'lane-v1',
    });
    const b = blockedFrom(nth, deadButton);
    const before = server.store.list().length;
    const { result } = await runAttempt({
      api: fake.api,
      adapters,
      open: b.open,
      deployment,
      logger: quiet,
    });
    return { result, log: fake.log, calls: b.calls, sent: server.store.list().length - before };
  };

  it('T-1022 AC 1: blocked while the permission was asked: the intent is marked, nothing is clicked, and the run reports a challenge', async () => {
    // Asked when the page opens, after the fill, before the permission, and after it: the fourth.
    const out = await run(4);
    expect(out.result).toMatchObject({ outcome: 'challenge', challenge: 'captcha' });
    expect(out.log).toEqual(['bundle', 'intent', 'result']);
    expect(out.calls).not.toContain('click');
    expect(out.sent).toBe(0);
  });

  it('T-1022 AC 1: blocked after the click on a page that confirms: the send stands and the report says a check was there', async () => {
    const out = await run(5);
    expect(out.result).toMatchObject({ outcome: 'submitted', challenge: 'captcha' });
    expect(out.sent).toBe(1);
  });

  it('T-1022 AC 1: blocked after the click on a page that does not confirm: the report stays failed, not a challenge', async () => {
    const out = await run(5, true);
    expect(out.result.outcome).toBe('failed');
    expect(out.sent).toBe(0);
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

  it('CO-17: allows only the target vendor exact hosts and the shared assets', () => {
    const host = 'boards.greenhouse.io';
    expect(prodRequestAllowed('https://boards-api.greenhouse.io/v1/x', host)).toBe(true);
    expect(prodRequestAllowed('https://fonts.gstatic.com/a.woff2', host)).toBe(true);
    // Another vendor, an unlisted vendor subdomain, a lookalike: all refused.
    expect(prodRequestAllowed('https://jobs.lever.co/acme', host)).toBe(false);
    expect(prodRequestAllowed('https://cdn.greenhouse.io/x.js', host)).toBe(false);
    expect(prodRequestAllowed('https://evilboards.greenhouse.io/', host)).toBe(false);
    // A target that is no vendor's exact target allows nothing at all.
    expect(prodRequestAllowed('https://boards.greenhouse.io/', 'evil.example')).toBe(false);
  });
});

describe('report delivery', () => {
  it('says so when the final report did not land', async () => {
    const fake = fakeApi(await bundleFor(server, 'standard'), {
      allowed: true,
      policyVersion: 'lane-v1',
    });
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

  it('refuses the serialization shim in prod', () => {
    const prod = { env: 'prod', isProd: true, reasons: [] } as const;
    expect(() => opener(browser, { deployment: prod, serializationShim: true })).toThrow(/prod/);
  });
});
