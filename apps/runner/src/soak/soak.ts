/**
 * The go-live fixture soak (T-409 section 10, docs/runbooks/auto-runner-gate.md): N consecutive
 * runner attempts across the fixture variants. A run counts as clean only when
 * - a fillable variant ends `submitted`, the fixture store holds exactly one new accepted
 *   submission for it, and the click gate was asked exactly once;
 * - a challenge variant ends `challenge` with zero page actions before the click, or, for the
 *   after-click variant, with no accepted submission;
 * - a refused click gate leaves the store untouched.
 * Anything else is a failure, and any accepted submission that should not exist is a WRONG SUBMIT.
 */
import { type BrowserDriver } from '@autopilot/ats-core';
import type { FixtureServer } from '@autopilot/fixtures-ats';
import type { Browser } from 'playwright';
import { opener } from '../browser.js';
import { runAttempt, type OpenedPage } from '../run.js';
import { greenhouse, lever, ashby } from '@autopilot/ats-adapters';
import { bundleFor, fakeApi } from './fixture-bundle.js';

export const FILLABLE = [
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
] as const;

export type Scenario =
  | { readonly kind: 'fillable'; readonly variant: string }
  | { readonly kind: 'challenge_before_click'; readonly variant: string; readonly qs: string }
  | { readonly kind: 'challenge_after_click'; readonly variant: string }
  | { readonly kind: 'gate_refused'; readonly variant: string };

export const SCENARIOS: readonly Scenario[] = [
  ...FILLABLE.map((variant) => ({ kind: 'fillable', variant }) as const),
  { kind: 'challenge_before_click', variant: 'challenge-captcha', qs: '' },
  { kind: 'challenge_before_click', variant: 'challenge-login', qs: '' },
  { kind: 'challenge_before_click', variant: 'standard', qs: '?challenge=captcha' },
  { kind: 'challenge_after_click', variant: 'challenge-email-code' },
  { kind: 'gate_refused', variant: 'standard' },
];

export interface SoakReport {
  readonly runs: number;
  readonly clean: number;
  /** Accepted submissions that should not exist (challenge or refused runs, or a double submit). */
  readonly wrongSubmits: number;
  readonly failures: readonly {
    readonly run: number;
    readonly scenario: string;
    readonly why: string;
  }[];
}

function counted(open: ReturnType<typeof opener>) {
  let actions = 0;
  const wrapped = async (url: string, host: string): Promise<OpenedPage> => {
    const page = await open(url, host);
    const d = page.driver;
    const bump =
      <A extends unknown[], R>(fn: (...a: A) => Promise<R>) =>
      (...a: A): Promise<R> => {
        actions += 1;
        return fn(...a);
      };
    const driver: BrowserDriver = {
      runtime: d.runtime,
      snapshot: () => d.snapshot(),
      typeText: bump((s: string, v: string) => d.typeText(s, v)),
      selectOption: bump((s: string, l: string) => d.selectOption(s, l)),
      setChecked: bump((s: string, c: boolean) => d.setChecked(s, c)),
      setFile: bump((s: string, f: Parameters<BrowserDriver['setFile']>[1]) => d.setFile(s, f)),
      click: bump((s: string) => d.click(s)),
      screenshot: (m) => d.screenshot(m),
    };
    return { ...page, driver };
  };
  return { open: wrapped, actions: () => actions };
}

const accepted = (server: FixtureServer) =>
  server.store.list().filter((s) => s.outcome === 'accepted').length;

export async function runSoak(opts: {
  readonly server: FixtureServer;
  readonly browser: Browser;
  readonly runs: number;
}): Promise<SoakReport> {
  const deployment = { env: 'test', isProd: false, reasons: ['soak'] } as const;
  const quiet = { info: () => undefined, warn: () => undefined };
  const adapters = { greenhouse, lever, ashby };
  const failures: { run: number; scenario: string; why: string }[] = [];
  let clean = 0;
  let wrongSubmits = 0;
  for (let run = 0; run < opts.runs; run += 1) {
    const scenario = SCENARIOS[run % SCENARIOS.length] as Scenario;
    const name = `${scenario.kind}:${scenario.variant}`;
    const before = accepted(opts.server);
    const qs = scenario.kind === 'challenge_before_click' ? scenario.qs : '';
    const intent =
      scenario.kind === 'gate_refused'
        ? ({ allowed: false, reason: 'kill_switch' } as const)
        : ({ allowed: true, policyVersion: 'soak' } as const);
    const fake = fakeApi(await bundleFor(opts.server, scenario.variant, qs), intent);
    const c = counted(opener(opts.browser, { deployment, logger: quiet, serializationShim: true }));
    const { result } = await runAttempt({
      api: fake.api,
      adapters,
      open: c.open,
      deployment,
      logger: quiet,
    });
    const added = accepted(opts.server) - before;
    let why: string | null = null;
    if (scenario.kind === 'fillable') {
      if (result.outcome !== 'submitted') why = `outcome ${result.outcome}`;
      else if (added !== 1) why = `${String(added)} accepted submissions`;
      else if (fake.log.filter((l) => l === 'intent').length !== 1) why = 'gate not asked once';
      if (added > 1) wrongSubmits += added - 1;
    } else {
      if (added > 0) wrongSubmits += added;
      if (scenario.kind === 'challenge_before_click') {
        if (result.outcome !== 'challenge') why = `outcome ${result.outcome}`;
        else if (c.actions() !== 0) why = 'page actions before the challenge stop';
      } else if (scenario.kind === 'challenge_after_click') {
        if (result.outcome !== 'challenge') why = `outcome ${result.outcome}`;
      } else if (result.outcome !== 'refused') why = `outcome ${result.outcome}`;
      if (added > 0) why = `${String(added)} accepted submission(s) that must not exist`;
    }
    if (why === null) clean += 1;
    else failures.push({ run, scenario: name, why });
  }
  return { runs: opts.runs, clean, wrongSubmits, failures };
}
