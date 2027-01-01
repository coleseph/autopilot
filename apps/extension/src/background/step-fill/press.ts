/**
 * One press of "Fill this step" (T-754 section 3, steps 3 to 5; D4, D7, D10, D12, D13).
 *
 * In order: the tab's address from the browser; the system's permission; the session (`open`);
 * the notice; the permission again and the step script; the plan, made by the script from its own
 * address; `values` with the address read again; the fill, made by the script from its own address
 * read again; the counts to `result`. Every refusal ends the press and says why. Values live in
 * this function's memory for one fill and go only to the script.
 */
import {
  extensionStepFillOpen,
  extensionStepFillResult,
  extensionStepFillValues,
  PERSON_SENDS_S3_KEYS,
  type StepFillRefusal,
} from '@autopilot/contracts';
import type { AuthedApi } from '../api.js';
import type { BuildTarget } from '../../hosts.js';
import { stepPlaceOf } from '../../step-hosts.js';
import type { SessionStore, TabSession } from './session.js';
import {
  apiFailure,
  askScript,
  hasSitePermission,
  inject,
  pageUrl,
  type ApiFailure,
  type TabDeps,
} from './tab.js';
import { flushChecks } from './watch.js';
import { FillReplySchema, PlanReplySchema, type PlanReplyParsed } from './wire.js';

export interface PressDeps extends TabDeps {
  readonly api: AuthedApi;
  readonly target: BuildTarget;
  readonly sessions: SessionStore;
  readonly now: () => number;
  /** Ends a session on the server and in this tab (`ended`). */
  end(tabId: number, reason: 'check' | 'stopped' | 'off_tenant'): Promise<void>;
}

export type PressRefusal =
  | 'no_access'
  | 'not_here'
  | 'not_yet'
  | 'no_permission'
  | 'page_gone'
  | ApiFailure
  | StepFillRefusal
  | Extract<PlanReplyParsed, { ok: false }>['reason'];

export type YoursLine = Extract<PlanReplyParsed, { ok: true }>['yours'][number];

export type PressReply =
  | { readonly ok: false; readonly reason: PressRefusal }
  | { readonly ok: false; readonly reason: 'notice' }
  | {
      readonly ok: true;
      readonly status: 'filled' | 'page_moved';
      readonly counts: { filled: number; hadSomething: number; yours: number; never: number };
      /** Page text, for the panel only. */
      readonly yours: readonly YoursLine[];
    };

const no = (reason: PressRefusal): PressReply => ({ ok: false, reason });

/** The session of this tab, opened on the server when there is none (or a worker restarted). */
async function sessionFor(
  deps: PressDeps,
  tabId: number,
  url: string,
  script: string,
): Promise<TabSession | PressRefusal> {
  const held = await deps.sessions.get(tabId);
  if (held !== null && deps.sessions.savedKeys(held.sessionId) !== undefined) return held;
  // A check the server has not taken yet goes first, so no new session can forget it (D16).
  await flushChecks(deps);
  let r;
  try {
    r = await deps.api.call(extensionStepFillOpen, { body: { url } });
  } catch (err) {
    return apiFailure(err);
  }
  if (!r.allowed) return r.reason;
  const pending = (await deps.sessions.checks()).some((c) => c.applicationId === r.applicationId);
  if (pending) return 'check_seen';
  const s: TabSession = {
    sessionId: r.sessionId,
    applicationId: r.applicationId,
    system: r.system,
    script,
    tenant: r.tenant,
    jobRef: r.jobRef,
    noticeSeen: r.notice.seen,
    noticeVersion: r.notice.version,
    filledAt: held?.filledAt ?? null,
    pressed: held?.pressed ?? false,
    askSent: false,
  };
  deps.sessions.setSavedKeys(s.sessionId, r.savedQuestionKeys);
  await deps.sessions.put(tabId, s);
  return s;
}

/** Steps 3 and 4: the address, the permission, the session and the notice. */
async function ready(
  deps: PressDeps,
  tabId: number,
): Promise<TabSession | PressRefusal | 'notice'> {
  const url = await pageUrl(deps, tabId);
  if (url === null) return 'no_access';
  const place = stepPlaceOf(url, deps.target);
  if (place === null) return 'not_here';
  const { script } = place;
  if (script === null || !deps.scripts.includes(script)) return 'not_yet';
  if (!(await hasSitePermission(deps, url))) return 'no_permission';
  const s = await sessionFor(deps, tabId, url, script);
  if (typeof s === 'string') return s;
  return s.noticeSeen ? s : 'notice';
}

const pinnedOf = (s: TabSession) => ({ tenant: s.tenant, job: s.jobRef });

/** Step 5, first half: the script plans from its own address. */
async function plan(
  deps: PressDeps,
  tabId: number,
  s: TabSession,
): Promise<PlanReplyParsed | PressRefusal> {
  const injected = await inject(deps, tabId, 'step', s.script);
  if (injected !== 'injected') return injected === 'no_permission' ? 'no_permission' : 'page_gone';
  const saved = deps.sessions.savedKeys(s.sessionId) ?? [];
  const p = await askScript(
    deps,
    tabId,
    { type: 'step.plan', pinned: pinnedOf(s), savedQuestionKeys: saved },
    PlanReplySchema,
  );
  if (p === null) return 'page_gone';
  if (!p.ok) return p;
  // Only keys the server gave this person may go back; anything else is dropped here too.
  return { ...p, questionKeys: p.questionKeys.filter((k) => saved.includes(k)) };
}

type Values = [string, string | string[]][];

/** The person's answers for the planned keys, for the address the tab holds now. */
async function values(
  deps: PressDeps,
  tabId: number,
  s: TabSession,
  p: Extract<PlanReplyParsed, { ok: true }>,
): Promise<Values | PressRefusal> {
  // Called also when no field is ours (empty lists): the server reads the switch and records the
  // press, so `result` has a press to count (Security, part 4 point 3).
  const url = await pageUrl(deps, tabId);
  if (url === null) return 'page_gone';
  let r;
  try {
    r = await deps.api.call(extensionStepFillValues, {
      body: { sessionId: s.sessionId, url, answerKeys: p.answerKeys, questionKeys: p.questionKeys },
    });
  } catch (err) {
    return apiFailure(err);
  }
  if (!r.allowed) return r.reason;
  return [...r.answers, ...r.questions].map((a) => [a.key, a.value] as [string, string | string[]]);
}

/** What the press ends in, when the plan, the values or the fill said no. */
async function refused(deps: PressDeps, tabId: number, reason: PressRefusal): Promise<PressReply> {
  if (reason === 'check' || reason === 'check_seen') await deps.end(tabId, 'check');
  // Another job in this tab, or a switch turned off: this session can never fill again.
  else if (reason === 'wrong_place') await deps.end(tabId, 'off_tenant');
  else if (reason === 'switch_off') await deps.end(tabId, 'stopped');
  else if (reason === 'session_ended') await deps.sessions.drop(tabId);
  return no(reason);
}

/**
 * The session is still this tab's, read anew (Security, part 4 point 1): a Stop, a closed tab or a
 * permission taken away while the server answered ends it, and then nothing is filled or stored.
 */
async function stillOpen(deps: PressDeps, tabId: number, s: TabSession): Promise<boolean> {
  const now = await deps.sessions.get(tabId);
  return now !== null && now.sessionId === s.sessionId;
}

/** Directly before the fill: the session, the address and the site's permission, all read anew. */
async function mayFill(
  deps: PressDeps,
  tabId: number,
  s: TabSession,
): Promise<PressRefusal | null> {
  if (!(await stillOpen(deps, tabId, s))) return 'session_ended';
  const url = await pageUrl(deps, tabId);
  if (url === null) return 'page_gone';
  return (await hasSitePermission(deps, url)) ? null : 'no_permission';
}

/** Step 5, second half: the fill, the counts to the server, and the watch armed. */
async function fill(
  deps: PressDeps,
  tabId: number,
  s: TabSession,
  p: Extract<PlanReplyParsed, { ok: true }>,
  vals: Values,
): Promise<PressReply> {
  const stop = await mayFill(deps, tabId, s);
  if (stop !== null) return no(stop);
  const f = await askScript(deps, tabId, { type: 'step.fill', values: vals }, FillReplySchema);
  if (f === null || f.status === 'no_plan') return no('page_gone');
  // A check is kept before anything else can fail (Security, part 4 point 2).
  if (f.status !== 'filled' && f.status !== 'page_moved') return refused(deps, tabId, f.status);
  try {
    await deps.api.call(extensionStepFillResult, {
      body: {
        sessionId: s.sessionId,
        filled: f.counts.filled,
        hadValue: f.counts.hadSomething,
        yours: f.counts.yours,
        neverFilled: f.counts.never,
        s3Keys: f.filledKeys.filter((k) => PERSON_SENDS_S3_KEYS.includes(k)),
      },
    });
  } catch (err) {
    return no(apiFailure(err));
  }
  if (!(await stillOpen(deps, tabId, s))) return no('session_ended');
  await deps.sessions.put(tabId, { ...s, filledAt: deps.now(), pressed: false, askSent: false });
  return { ok: true, status: f.status, counts: f.counts, yours: p.yours };
}

export async function press(deps: PressDeps, tabId: number): Promise<PressReply> {
  const s = await ready(deps, tabId);
  if (s === 'notice') return { ok: false, reason: 'notice' };
  if (typeof s === 'string') return no(s);
  const p = await plan(deps, tabId, s);
  if (typeof p === 'string') return no(p);
  if (!p.ok) return refused(deps, tabId, p.reason);
  const vals = await values(deps, tabId, s, p);
  if (typeof vals === 'string') return refused(deps, tabId, vals);
  return fill(deps, tabId, s, p, vals);
}
