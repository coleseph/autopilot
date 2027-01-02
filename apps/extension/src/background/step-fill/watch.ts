/**
 * After a fill: watching the session's tab for the site's last page (T-754 D16, D17, section 3
 * step 7), and every way a session ends.
 *
 * When the tab finishes loading a page, the background checks the time, the tab's address, the
 * system and the site's permission, and only then injects the watch script, which says the kind of
 * page and nothing else. A confirmation counts on the server only with the person's own press after
 * our last fill; without one the panel asks "Did you send it?". A visible check ends filling in this
 * application for good. A closed tab, a page off the system, a permission taken away or an hour
 * without a press ends the session.
 */
import {
  extensionStepFillConfirmed,
  extensionStepFillEnded,
  extensionStepFillPermission,
  type STEP_FILL_ENDINGS,
} from '@autopilot/contracts';
import type { AuthedApi } from '../api.js';
import type { BuildTarget } from '../../hosts.js';
import { stepPlaceOf } from '../../step-hosts.js';
import { stillOpen, type SessionStore, type TabSession } from './session.js';
import { apiFailure, askScript, hasSitePermission, inject, pageUrl, type TabDeps } from './tab.js';
import { WatchReplySchema } from './wire.js';

/** The watch ends this long after the last fill (section 3 step 7). */
export const WATCH_FOR_MS = 60 * 60 * 1000;

export type Ending = (typeof STEP_FILL_ENDINGS)[number];

export interface WatchDeps extends TabDeps {
  readonly api: AuthedApi;
  readonly target: BuildTarget;
  readonly sessions: SessionStore;
  readonly now: () => number;
  /** Tells an open side panel that this tab's state changed; it asks again. */
  changed(tabId: number): void;
}

type EndDeps = Pick<WatchDeps, 'api' | 'sessions'>;

/** Tells the server of one check; true once it took it. */
async function sendEnded(deps: EndDeps, sessionId: string, reason: Ending): Promise<boolean> {
  try {
    await deps.api.call(extensionStepFillEnded, { body: { sessionId, reason } });
    return true;
  } catch {
    return false;
  }
}

/**
 * Sends again every check the server has not taken yet (D16; Security, part 4 point 2). A check
 * stays until `ended` answered, so no later `open` can forget it.
 */
export async function flushChecks(deps: EndDeps): Promise<void> {
  for (const c of await deps.sessions.checks()) {
    if (await sendEnded(deps, c.sessionId, c.reason)) await deps.sessions.removeCheck(c.sessionId);
  }
}

/**
 * Ends the session on the server and forgets it here. A failed call still forgets the session, but
 * a check is kept as pending until the server has it.
 */
export async function endSession(deps: WatchDeps, tabId: number, reason: Ending): Promise<void> {
  const s = await deps.sessions.get(tabId);
  if (s === null) return;
  const isCheck = reason === 'check' || reason === 'blocked';
  if (isCheck)
    await deps.sessions.addCheck({
      sessionId: s.sessionId,
      applicationId: s.applicationId,
      reason,
    });
  await deps.sessions.drop(tabId);
  if ((await sendEnded(deps, s.sessionId, reason)) && isCheck)
    await deps.sessions.removeCheck(s.sessionId);
  deps.changed(tabId);
}

/** Why watching this tab stops before any script is injected, or null to go on. */
async function stopBeforeLooking(
  deps: WatchDeps,
  tabId: number,
  s: TabSession,
): Promise<Ending | 'not_yet' | { url: string }> {
  if (s.filledAt === null) return 'not_yet';
  if (deps.now() - s.filledAt > WATCH_FOR_MS) return 'timeout';
  const url = await pageUrl(deps, tabId);
  // Without the site's permission the browser does not tell us the address.
  if (url === null) return 'permission_removed';
  const place = stepPlaceOf(url, deps.target);
  if (place === null || place.system !== s.system || place.script !== s.script) return 'off_tenant';
  if (!(await hasSitePermission(deps, url))) return 'permission_removed';
  return { url };
}

async function confirmed(
  deps: WatchDeps,
  tabId: number,
  s: TabSession,
  url: string,
): Promise<void> {
  let changed = false;
  try {
    const r = await deps.api.call(extensionStepFillConfirmed, {
      body: { sessionId: s.sessionId, url, trustedPress: s.pressed },
    });
    changed = r.state === 'submitted';
  } catch (err) {
    if (apiFailure(err) === 'not_paired') return;
  }
  // A Stop while the server answered is not undone (Security, part 4).
  if (!(await stillOpen(deps.sessions, tabId, s))) return;
  if (changed) await deps.sessions.drop(tabId);
  else await deps.sessions.put(tabId, { ...s, askSent: true });
  deps.changed(tabId);
}

/** A page of the session's tab finished loading. */
export async function onPageLoaded(deps: WatchDeps, tabId: number): Promise<void> {
  const s = await deps.sessions.get(tabId);
  if (s === null) return;
  const go = await stopBeforeLooking(deps, tabId, s);
  if (go === 'not_yet') return;
  if (typeof go === 'string') {
    await endSession(deps, tabId, go);
    return;
  }
  if ((await inject(deps, tabId, 'watch', s.script)) !== 'injected') return;
  const reply = await askScript(
    deps,
    tabId,
    { type: 'watch.ask', pinned: { tenant: s.tenant, job: s.jobRef } },
    WatchReplySchema,
  );
  if (reply === null) return;
  if (reply.kind === 'confirmation') await confirmed(deps, tabId, s, go.url);
  else if (reply.kind === 'check') await endSession(deps, tabId, 'check');
  else if (reply.kind === 'wrong_place') await endSession(deps, tabId, 'off_tenant');
}

/** The person pressed something in the page after our fill: the one listener's report (D17). */
export async function onPressed(deps: WatchDeps, tabId: number, system: string): Promise<void> {
  const s = await deps.sessions.get(tabId);
  if (s === null || s.system !== system || s.filledAt === null || s.pressed) return;
  await deps.sessions.put(tabId, { ...s, pressed: true });
}

/** The person took a site's permission away: every session on a host no longer granted ends. */
export async function onPermissionRemoved(deps: WatchDeps): Promise<void> {
  for (const [tabId, s] of await deps.sessions.all()) {
    const url = await pageUrl(deps, tabId);
    if (url !== null && (await hasSitePermission(deps, url))) continue;
    await endSession(deps, tabId, 'permission_removed');
    await deps.api
      .call(extensionStepFillPermission, { body: { system: s.system, granted: false } })
      .catch(() => undefined);
  }
}

/**
 * "Yes, I sent it" (D17). The person says so in the app, with T-1021's "I sent it myself", which
 * the extension cannot call: the application's page opens at that section, and watching this tab
 * ends. It is recorded as the person's report there, never as a confirmation.
 */
export async function openSentPage(
  deps: WatchDeps & { readonly appOrigin: string; openTab(url: string): Promise<void> },
  tabId: number,
): Promise<{ ok: boolean; reason?: string }> {
  const s = await deps.sessions.get(tabId);
  if (s === null) return { ok: false, reason: 'no_session' };
  const url = new URL(`/applications/${encodeURIComponent(s.applicationId)}`, deps.appOrigin);
  url.hash = 'sent-myself';
  try {
    await deps.openTab(url.href);
  } catch {
    return { ok: false, reason: 'failed' };
  }
  await endSession(deps, tabId, 'stopped');
  return { ok: true };
}
