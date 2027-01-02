/**
 * T-1022 part 3 in the runner, on the practice site in real Chromium (loopback only): the early
 * answer of the hiring system's switch lets a run go on past an invisible check, the class the
 * runner sees travels with the click request, the server's answer at the click decides, and the
 * page is looked at once more before the click. Nothing here touches a check: the tests count
 * every call that can change the page.
 */
import { ashby, greenhouse, lever } from '@autopilot/ats-adapters';
import type { BrowserDriver } from '@autopilot/ats-core';
import type { AutoCheckClass } from '@autopilot/contracts';
import { startFixtureServer, type FixtureServer } from '@autopilot/fixtures-ats';
import { chromium, type Browser } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { IntentDecision } from './api.js';
import { opener } from './browser.js';
import { runAttempt, type OpenedPage } from './run.js';
import { bundleFor, fakeApi } from './soak/fixture-bundle.js';

const deployment = { env: 'test', isProd: false, reasons: ['test'] } as const;
const quiet = { info: () => undefined, warn: () => undefined };
const adapters = { greenhouse, lever, ashby };
const YES: IntentDecision = { allowed: true, policyVersion: 'lane-v2' };
const PASSIVE = '?challenge=captcha-passive';
const VISIBLE = '?challenge=captcha-visible';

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

/** What a run did to the page: every call that can change it, by name. */
const ACTIONS = ['typeText', 'selectOption', 'setChecked', 'setFile', 'click'] as const;

interface Rig {
  /** The page the form is on. */
  readonly qs: string;
  /** The early answer in the bundle; anything a broken server might send. */
  readonly early: unknown;
  /** The server's answer at the click, by the class the runner reports. */
  readonly atClick: IntentDecision | ((c: AutoCheckClass) => IntentDecision);
  /** After the click permission was asked, the page reads as this other page does. */
  readonly turnsInto?: string;
}

async function run(rig: Rig) {
  const bundle = await bundleFor(server, 'standard', rig.qs);
  const calls: string[] = [];
  let asked = false;
  const fake = fakeApi({ ...bundle, passiveChecks: rig.early as boolean }, (c) => {
    asked = true;
    return typeof rig.atClick === 'function' ? rig.atClick(c) : rig.atClick;
  });
  const real = opener(browser, { deployment, logger: quiet });
  const open = async (url: string, host: string): Promise<OpenedPage> => {
    const page = await real(url, host);
    const other =
      rig.turnsInto === undefined
        ? null
        : await real(`${url.split('?')[0] ?? url}${rig.turnsInto}`, host);
    const d = page.driver;
    const counted = Object.fromEntries(
      ACTIONS.map((name) => [
        name,
        (...a: unknown[]) => {
          calls.push(name);
          return (d[name] as (...x: unknown[]) => Promise<void>)(...a);
        },
      ]),
    ) as Pick<BrowserDriver, (typeof ACTIONS)[number]>;
    const driver: BrowserDriver = {
      ...d,
      ...counted,
      snapshot: () => (asked && other !== null ? other.driver.snapshot() : d.snapshot()),
    };
    return {
      ...page,
      driver,
      close: async () => {
        await other?.close();
        await page.close();
      },
    };
  };
  const before = server.store.list().length;
  const { result } = await runAttempt({ api: fake.api, adapters, open, deployment, logger: quiet });
  return {
    result,
    log: fake.log,
    classes: fake.classes,
    calls,
    clicks: calls.filter((c) => c === 'click').length,
    sent: server.store.list().length - before,
  };
}

describe('T-1022: a form whose only check is invisible, in the runner', () => {
  it('T-1022 AC 2: both answers exactly true: the form is sent once, the class is reported as passive, and the page gets the same actions as a form with no check', async () => {
    const plain = await run({ qs: '', early: true, atClick: YES });
    const out = await run({ qs: PASSIVE, early: true, atClick: YES });
    expect(out.result).toMatchObject({ outcome: 'submitted', challenge: null });
    expect(out.classes).toEqual(['passive']);
    expect(out.sent).toBe(1);
    // Hands off: not one call more than on the same form without a check.
    expect(out.calls).toEqual(plain.calls);
  });

  it.each([false, 'true', 1, null, undefined])(
    'T-1022 AC 2: an early answer of %j is closed: the run stops at the first look, with no action and no click request',
    async (early) => {
      const out = await run({ qs: PASSIVE, early, atClick: YES });
      expect(out.result.outcome).toBe('challenge');
      expect(out.calls).toEqual([]);
      expect(out.log).toEqual(['bundle', 'result']);
      expect(out.sent).toBe(0);
    },
  );

  it('T-1022 AC 3: open at the start and closed at the click: the server refuses on the class, and nothing is clicked', async () => {
    const out = await run({
      qs: PASSIVE,
      early: true,
      atClick: (c) => (c === 'passive' ? { allowed: false, reason: 'passive_check_closed' } : YES),
    });
    expect(out.classes).toEqual(['passive']);
    // The check is still on the page and may not be passed: the report names it.
    expect(out.result.outcome).toBe('challenge');
    expect(out.result.challenge).not.toBeNull();
    expect(out.clicks).toBe(0);
    expect(out.sent).toBe(0);
  });

  it.each([true, false])(
    'T-1022 AC 2: a form with no check does not depend on the answer (early %j): class none, sent',
    async (early) => {
      const out = await run({ qs: '', early, atClick: YES });
      expect(out.classes).toEqual(['none']);
      expect(out.result.outcome).toBe('submitted');
      expect(out.sent).toBe(1);
    },
  );

  it('T-1022 AC 4: a visible check stops the run with the switch open: no action, no click request', async () => {
    const out = await run({ qs: VISIBLE, early: true, atClick: YES });
    expect(out.result.outcome).toBe('challenge');
    expect(out.calls).toEqual([]);
    expect(out.log).toEqual(['bundle', 'result']);
  });

  it.each([
    ['none was reported and an invisible check shows', '', PASSIVE, 'none'],
    ['passive was reported and a visible check shows', PASSIVE, VISIBLE, 'passive'],
    ['passive was reported and no check shows', PASSIVE, '', 'passive'],
  ])(
    'T-1022 AC 4: the last look: %s, so there is no click and the run reports a challenge',
    async (_what, qs, turnsInto, reported) => {
      const out = await run({ qs, early: true, atClick: YES, turnsInto });
      expect(out.classes).toEqual([reported]);
      // The permission was given, so the intent is marked; the worker treats it as interrupted.
      expect(out.log).toEqual(['bundle', 'intent', 'result']);
      expect(out.result.outcome).toBe('challenge');
      expect(out.clicks).toBe(0);
      expect(out.sent).toBe(0);
    },
  );
});
