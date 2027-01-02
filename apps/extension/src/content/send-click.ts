/**
 * The one place in the extension that presses a site's Submit button (T-957, docs/design/T-957.md
 * D5 and section 7). It answers the background only, in the top frame of an application page:
 *
 * - `send.page`: goes to the form's last step and says what stands there, in kinds, never values.
 * - `send.click`: the server has just said yes. Looks at the page once more, presses the button
 *   once with a plain `click()`, and watches for up to 30 seconds. Anything that changed since the
 *   server's answer means no press.
 * - `send.state`: what the page shows now, for the page that follows the press.
 *
 * A build that is not for production presses only on the loopback fixtures (D8), whatever a message
 * says. A bot check is never touched, read or waited on (ADR-0034).
 */
import {
  advanceToLastStep,
  captureDomSnapshot,
  challengeClassOf,
  createDomDriver,
  detectChallenges,
  issuesOf,
  readBuildTarget,
  type DomSnapshot,
} from '@autopilot/ats-core';
import type { ExtensionPageFacts } from '@autopilot/contracts';
import { z } from 'zod';
import { flagsFor } from '../build-flags.js';
import { adapterForUrl, BUILD_TARGETS, LOOPBACK_HOSTS, type BuildTarget } from '../hosts.js';
import type { PageState } from '../send-state.js';
import type { ContentSpec, RuntimeLike } from './run.js';

export interface SendSpec extends ContentSpec {
  /** The page is signed in to an account with the hiring system (D9). Absent: it has no accounts. */
  signedIn?(snap: DomSnapshot): boolean;
}

export interface SendEnv {
  readonly document: Document;
  readonly runtime: Pick<RuntimeLike, 'id' | 'onMessage'>;
  /** Tests replace what needs a real page. */
  readonly snapshot?: () => DomSnapshot;
  readonly buildTarget?: string;
  readonly wait?: (ms: number) => Promise<void>;
  readonly toLastStep?: () => Promise<unknown>;
}

const Ask = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('send.page') }),
  z.strictObject({ type: z.literal('send.state') }),
  z.strictObject({
    type: z.literal('send.click'),
    /** The page the server said yes to. */
    url: z.string().max(2048),
    checkClass: z.enum(['none', 'passive']),
  }),
]);
type Click = Extract<z.infer<typeof Ask>, { type: 'send.click' }>;

/** How long the page may take to show a confirmation or an error after the press. */
const WATCH_MS = 30_000;
const LOOK_EVERY_MS = 250;

/** May this build press Submit on this page? Production: the adapter's hosts. Else: loopback only. */
export function mayPress(url: string, buildTarget: string): boolean {
  if (!(BUILD_TARGETS as readonly string[]).includes(buildTarget)) return false;
  if (adapterForUrl(url, buildTarget as BuildTarget) === null) return false;
  return (
    flagsFor(buildTarget).submitAssistEnabled ||
    (LOOPBACK_HOSTS as readonly string[]).includes(new URL(url).hostname)
  );
}

/** What stands on the page, for the server's rules. */
export function pageFacts(spec: SendSpec, snap: DomSnapshot): ExtensionPageFacts {
  const kinds = new Set<ExtensionPageFacts['issueKinds'][number]>();
  // A check is reported by its class, never as an issue.
  for (const { kind } of issuesOf(snap, spec, true)) if (kind !== 'challenge') kinds.add(kind);
  if (spec.submitButton(snap) === null) kinds.add('no_submit_button');
  return {
    url: snap.url.slice(0, 2048),
    checkClass: challengeClassOf(detectChallenges(snap)) ?? 'none',
    signedIn: spec.signedIn?.(snap) ?? false,
    issueKinds: [...kinds],
  };
}

/** After the press: the site's confirmation, a check that asks for a person, new errors, or nothing. */
export function pageState(
  spec: SendSpec,
  snap: DomSnapshot,
  alertsBefore: readonly string[] = [],
): PageState {
  if (spec.isConfirmation(snap)) return 'confirmed';
  if (challengeClassOf(detectChallenges(snap)) === 'interactive') return 'check';
  const wrong =
    snap.controls.some((c) => c.invalid && c.visible) ||
    snap.alerts.some((a) => !alertsBefore.includes(a));
  return wrong && spec.submitButton(snap) !== null ? 'errors' : 'none';
}

const pause = (ms: number) =>
  new Promise<void>((resolve) => {
    setTimeout(resolve, ms);
  });

export function startSend(spec: SendSpec, env: SendEnv): void {
  const { document: doc, runtime } = env;
  const look = env.snapshot ?? (() => captureDomSnapshot(doc));
  const target = env.buildTarget ?? readBuildTarget();
  const wait = env.wait ?? pause;
  const toLastStep =
    env.toLastStep ?? (() => advanceToLastStep(createDomDriver(doc), spec, 10, true));
  let pressed = false;
  /** The alerts on the page when it last told the server what it shows. Null: it never did. */
  let alertsTold: readonly string[] | null = null;

  const watch = async (alertsBefore: readonly string[]): Promise<PageState> => {
    for (let waited = 0; ; waited += LOOK_EVERY_MS) {
      const state = pageState(spec, look(), alertsBefore);
      if (state !== 'none' || waited >= WATCH_MS) return state;
      await wait(LOOK_EVERY_MS);
    }
  };

  /** The button, if the page is still exactly what the server said yes to. */
  const button = (snap: DomSnapshot, ask: Click): HTMLElement | null => {
    if (pressed || snap.url !== ask.url || !mayPress(snap.url, target)) return null;
    // A new alert (the session ran out, the job closed) or a page that loaded again: not pressed.
    if (alertsTold === null || snap.alerts.some((a) => !alertsTold?.includes(a))) return null;
    const facts = pageFacts(spec, snap);
    if (facts.signedIn || facts.issueKinds.some((k) => k !== 'page_error')) return null;
    if (facts.checkClass !== 'none' && facts.checkClass !== ask.checkClass) return null;
    const selector = spec.submitButton(snap);
    const el = selector === null ? null : doc.querySelector<HTMLButtonElement>(selector);
    return el === null || el.disabled ? null : el;
  };

  const tell = (snap: DomSnapshot): ExtensionPageFacts => {
    alertsTold = snap.alerts;
    return pageFacts(spec, snap);
  };

  const click = async (ask: Click) => {
    const snap = look();
    const el = button(snap, ask);
    if (el === null) return { clicked: false };
    pressed = true;
    el.click();
    return { clicked: true, state: await watch(snap.alerts) };
  };

  const answer = async (ask: z.infer<typeof Ask>): Promise<unknown> => {
    switch (ask.type) {
      case 'send.page':
        await toLastStep();
        return tell(look());
      case 'send.state':
        return { state: await watch([]) };
      case 'send.click':
        return click(ask);
    }
  };

  runtime.onMessage.addListener((raw, sender, respond) => {
    if (sender.id !== runtime.id) return undefined;
    if (doc.defaultView !== null && doc.defaultView.parent !== doc.defaultView) return undefined;
    const ask = Ask.safeParse(raw);
    if (!ask.success) return undefined;
    void answer(ask.data).then(respond, () => {
      respond({ error: 'failed' });
    });
    return true;
  });
}
