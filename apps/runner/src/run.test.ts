/**
 * T-1022 part 1 without a browser: the run stops when a bot check could not load, at each point
 * it is asked, and the opener notes a blocked check by the vendor's name only. The same rules run
 * against Chromium in auto.e2e.test.ts; these cases keep them measured by the unit run.
 */
import {
  challengeClassOf,
  detectChallenges,
  type AtsAdapter,
  type AtsKind,
  type BrowserDriver,
  type CheckVendor,
  type DomSnapshot,
} from '@autopilot/ats-core';
import type { AutoBundle } from '@autopilot/contracts';
import type { Browser } from 'playwright';
import { describe, expect, it } from 'vitest';
import type { IntentDecision } from './api.js';
import { opener } from './browser.js';
import { runAttempt, type OpenedPage } from './run.js';
import { fakeApi } from './soak/fixture-bundle.js';

const deployment = { env: 'test', isProd: false, reasons: ['unit'] } as const;
const quiet = { info: () => undefined, warn: () => undefined };
const URL_ = 'http://127.0.0.1:4999/acme/jobs/1';
const bundle: AutoBundle = {
  attemptId: '01a29056-4fd9-71e7-93c9-bf0b9ef80c77',
  applicationId: '01a29056-4fc9-7437-af0a-45c8c0514497',
  ats: 'greenhouse',
  applyUrl: URL_,
  targetHost: '127.0.0.1:4999',
  traceId: 'trace-unit',
  plan: { version: 1, ats: 'greenhouse', ops: [], needsYou: [], skipped: [], complete: true },
  files: [],
  passiveChecks: false,
};
const ALLOWED: IntentDecision = { allowed: true, policyVersion: 'v-test' };

type Moment = 'open' | 'filled' | 'asked' | 'permitted' | 'clicked';
type After = 'submitted' | 'rejected' | 'needs_you';

type PageClass = 'none' | 'passive' | 'interactive';
/** What the page shows for each class: markers only, as the detector reads them. */
const MARKERS: Record<PageClass, string[]> = {
  none: [],
  passive: ['grecaptcha-badge'],
  interactive: ['h-captcha'],
};
const snap = (cls: PageClass): DomSnapshot => ({
  url: URL_,
  title: 'Job',
  controls: [],
  buttons: [],
  frames: [],
  challengeMarkers: MARKERS[cls],
  headings: [],
  alerts: [],
});

interface WorldOpts {
  /** The early answer in the bundle; any stored value. */
  readonly early?: unknown;
  /** The page's class, and from the moment the permission arrived when it differs. */
  readonly page?: PageClass;
  readonly pageAfterPermission?: PageClass;
}

/** A page whose check is reported blocked from one moment of the run on. */
function world(blockedFrom: Moment | null, after: After = 'submitted', opts: WorldOpts = {}) {
  const order: Moment[] = ['open', 'filled', 'asked', 'permitted', 'clicked'];
  let now: Moment = 'open';
  let clicks = 0;
  const reached = (m: Moment) => order.indexOf(now) >= order.indexOf(m);
  const classNow = (): PageClass =>
    reached('permitted')
      ? (opts.pageAfterPermission ?? opts.page ?? 'none')
      : (opts.page ?? 'none');
  const fake = fakeApi({ ...bundle, passiveChecks: opts.early as boolean }, ALLOWED);
  const api = {
    ...fake.api,
    submitIntent: async (checkClass: 'none' | 'passive') => {
      const decision = await fake.api.submitIntent(checkClass);
      now = 'permitted';
      return decision;
    },
  };
  const page: OpenedPage = {
    driver: { snapshot: () => Promise.resolve(snap(classNow())) } as unknown as BrowserDriver,
    host: () => '127.0.0.1:4999',
    blockedChecks: (): readonly CheckVendor[] =>
      blockedFrom !== null && reached(blockedFrom) ? ['recaptcha'] : [],
    close: () => Promise.resolve(),
  };
  const adapter = {
    detect: () => null,
    // As the real adapters: a check stops the first look unless it is invisible and open.
    verify: (_driver: BrowserDriver, o?: { passiveChecksOpen?: boolean }) =>
      Promise.resolve(
        classNow() === 'none' || (classNow() === 'passive' && o?.passiveChecksOpen === true)
          ? []
          : [{ kind: 'challenge', detail: 'captcha' }],
      ),
    fill: () => {
      now = 'filled';
      return Promise.resolve({
        status: 'filled',
        filled: [{}],
        issues: [],
        fellBack: [],
        challenges: [],
      });
    },
    submit: async (
      _driver: BrowserDriver,
      gate: { check(r: object): Promise<{ allowed: boolean }> },
      req: { applicationId: string; traceId: string },
    ) => {
      now = 'asked';
      const cls = challengeClassOf(detectChallenges(snap(classNow())));
      const decision = await gate.check({
        ...req,
        targetUrl: URL_,
        challengePresent: cls !== null,
        ...(cls === null ? {} : { challengeClass: cls }),
      });
      if (!decision.allowed) return { status: 'refused', decision };
      clicks += 1;
      now = 'clicked';
      if (after === 'submitted') return { status: 'submitted' };
      if (after === 'rejected') return { status: 'rejected', issues: [] };
      return { status: 'needs_you', afterSubmit: true, challenges: [{ kind: 'captcha' }] };
    },
  } as unknown as AtsAdapter;
  const run = () =>
    runAttempt({
      api,
      adapters: { greenhouse: adapter } as Readonly<Record<AtsKind, AtsAdapter>>,
      open: () => Promise.resolve(page),
      deployment,
      logger: quiet,
    });
  return { run, log: fake.log, clicks: () => clicks, classes: fake.classes };
}

describe('T-1022 AC 1: a bot check that could not load stops the run', () => {
  it('sends when nothing was blocked', async () => {
    const w = world(null);
    const { result } = await w.run();
    expect(result).toMatchObject({ outcome: 'submitted', challenge: null });
    expect(w.log).toEqual(['bundle', 'intent', 'result']);
    expect(w.clicks()).toBe(1);
  });

  it.each(['open', 'filled', 'asked'] as const)(
    'blocked from %s: no permission is asked and nothing is clicked',
    async (from) => {
      const w = world(from);
      const { result } = await w.run();
      expect(result).toMatchObject({ outcome: 'challenge', challenge: 'captcha' });
      expect(w.log).toEqual(['bundle', 'result']);
      expect(w.clicks()).toBe(0);
      // The vendor's name stays in the runner: the report has enums and counts only.
      expect(JSON.stringify(result)).not.toContain('recaptcha');
    },
  );

  it('blocked while the permission was asked: the intent is marked, and nothing is clicked', async () => {
    const w = world('permitted');
    const { result } = await w.run();
    expect(result).toMatchObject({ outcome: 'challenge', challenge: 'captcha' });
    expect(w.log).toEqual(['bundle', 'intent', 'result']);
    expect(w.clicks()).toBe(0);
  });

  it('blocked after the click: the report stays what the page showed', async () => {
    const sent = await world('clicked', 'submitted').run();
    // Confirmed, and never counted as clean.
    expect(sent.result).toMatchObject({ outcome: 'submitted', challenge: 'captcha' });
    // Not confirmed: still unclear, never turned into a stop that hides a possible send.
    const unclear = await world('clicked', 'rejected').run();
    expect(unclear.result).toMatchObject({ outcome: 'failed', challenge: null });
    const asked = await world('clicked', 'needs_you').run();
    expect(asked.result).toMatchObject({ outcome: 'challenge', challenge: 'captcha' });
  });
});

describe('T-1022: the invisible-check answer in the run, without a browser', () => {
  it('T-1022 AC 2: an invisible check is sent only with an early answer of exactly true, and the click names the class', async () => {
    const open = world(null, 'submitted', { early: true, page: 'passive' });
    expect((await open.run()).result).toMatchObject({ outcome: 'submitted', challenge: null });
    expect(open.classes).toEqual(['passive']);
    expect(open.clicks()).toBe(1);
    for (const early of [false, 'true', 1, null, undefined]) {
      const closed = world(null, 'submitted', { early, page: 'passive' });
      expect((await closed.run()).result).toMatchObject({ outcome: 'challenge' });
      expect(closed.log).toEqual(['bundle', 'result']);
      expect(closed.clicks()).toBe(0);
    }
  });

  it('T-1022 AC 2: a page without a check does not depend on the answer, and a visible one is never sent', async () => {
    for (const early of [true, false, null]) {
      const none = world(null, 'submitted', { early, page: 'none' });
      expect((await none.run()).result).toMatchObject({ outcome: 'submitted' });
      expect(none.classes).toEqual(['none']);
      const visible = world(null, 'submitted', { early, page: 'interactive' });
      expect((await visible.run()).result).toMatchObject({ outcome: 'challenge' });
      expect(visible.classes).toEqual([]);
      expect(visible.clicks()).toBe(0);
    }
  });

  it.each([
    ['none', 'passive'],
    ['passive', 'interactive'],
    ['passive', 'none'],
    ['none', 'interactive'],
  ] as const)(
    'T-1022 AC 4: the page showed %s when asked and %s when the permission arrived: no click',
    async (page, pageAfterPermission) => {
      const w = world(null, 'submitted', { early: true, page, pageAfterPermission });
      const { result } = await w.run();
      expect(result).toMatchObject({ outcome: 'challenge', challenge: 'captcha' });
      // The permission was given for the class reported, so the intent is marked.
      expect(w.log).toEqual(['bundle', 'intent', 'result']);
      expect(w.classes).toEqual([page]);
      expect(w.clicks()).toBe(0);
    },
  );
});

describe('T-1022 AC 1: the opener notes a blocked check by its vendor only', () => {
  type Handler = (route: {
    request(): { url(): string };
    continue(): Promise<void>;
    abort(): Promise<void>;
  }) => Promise<void>;
  function fakeBrowser() {
    let failed: ((request: { url(): string }) => void) | undefined;
    let handler: Handler | undefined;
    const verdicts: string[] = [];
    const context = {
      on: (_event: string, fn: (request: { url(): string }) => void) => {
        failed = fn;
      },
      route: (_glob: string, fn: Handler) => {
        handler = fn;
        return Promise.resolve();
      },
      newPage: () =>
        Promise.resolve({
          goto: () => Promise.resolve(null),
          url: () => 'https://boards.greenhouse.io/acme/jobs/1',
        }),
      close: () => Promise.resolve(),
    };
    const browser = { newContext: () => Promise.resolve(context) } as unknown as Browser;
    const ask = async (url: string) => {
      await handler?.({
        request: () => ({ url: () => url }),
        continue: () => {
          verdicts.push('continue');
          return Promise.resolve();
        },
        abort: () => {
          verdicts.push('abort');
          return Promise.resolve();
        },
      });
      return verdicts.at(-1);
    };
    return { browser, ask, fail: (url: string) => failed?.({ url: () => url }) };
  }
  const prod = { env: 'prod', isProd: true, reasons: [] } as const;
  const HOST = 'boards.greenhouse.io';

  it('a request our own pin aborts, and one that failed on the network', async () => {
    const b = fakeBrowser();
    const page = await opener(b.browser, { deployment: prod })(`https://${HOST}/acme/jobs/1`, HOST);
    expect(page.blockedChecks()).toEqual([]);
    expect(await b.ask(`https://${HOST}/acme/jobs/1`)).toBe('continue');
    // Blocked, but not a bot check: not noted.
    expect(await b.ask('https://tracker.example/pixel.gif')).toBe('abort');
    b.fail(`https://${HOST}/static/app.js`);
    expect(page.blockedChecks()).toEqual([]);
    expect(await b.ask('https://www.google.com/recaptcha/api.js?render=abc')).toBe('abort');
    expect(page.blockedChecks()).toEqual(['recaptcha']);
    b.fail('https://js.hcaptcha.com/1/api.js');
    b.fail('https://www.google.com/recaptcha/api2/anchor?k=abc');
    // Names only, each once: no address, path or key.
    expect(page.blockedChecks()).toEqual(['recaptcha', 'hcaptcha']);
    expect(page.host()).toBe(HOST);
    await page.close();
  });
});
