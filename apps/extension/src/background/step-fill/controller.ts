/**
 * Filling a step on a system where the person sends, in the background (T-754 part 4).
 *
 * It takes two kinds of message, both before the T-408 guard, which knows only the send-capable
 * content scripts: the side panel's `step.*` requests, and the one message a step script sends by
 * itself, `step.pressed`. Everything else is left to `acceptMessage`. It also listens to the tab
 * and permission events that end a session or show the site's last page.
 */
import { extensionStepFillNotice, extensionStepFillPermission } from '@autopilot/contracts';
import type { AuthedApi } from '../api.js';
import type { MessageSender } from '../chrome.js';
import type { BuildTarget } from '../../hosts.js';
import { stepPlaceOf, stepScriptsFor } from '../../step-hosts.js';
import type { StepChromeApi } from './chrome.js';
import { press, type PressReply } from './press.js';
import { createSessionStore, stillOpen, type SessionStore } from './session.js';
import { apiFailure, hasSitePermission, pageUrl } from './tab.js';
import {
  endSession,
  onPageLoaded,
  onPermissionRemoved,
  onPressed,
  openSentPage,
  type WatchDeps,
} from './watch.js';
import { StepPanelMessage, StepScriptMessage } from './wire.js';

export interface StepFillDeps {
  readonly chrome: StepChromeApi;
  readonly api: AuthedApi;
  readonly target: BuildTarget;
  readonly now: () => number;
  /** The web app's origin: "Yes, I sent it" opens the application's page there (T-1021). */
  readonly appOrigin: string;
  /** chrome.tabs.create, which needs no `tabs` permission. */
  openTab(url: string): Promise<void>;
}

/** What the panel shows for a tab. Asking opens nothing and injects nothing. */
type StepState =
  | { readonly kind: 'none' }
  | { readonly kind: 'not_yet'; readonly system: string }
  | { readonly kind: 'ask'; readonly system: string; readonly origins: readonly string[] }
  | {
      readonly kind: 'ready';
      readonly system: string;
      /** A fill happened in this tab and the tab is watched for the site's last page. */
      readonly watching: boolean;
      /** The last page was seen without the person's own press: ask "Did you send it?". */
      readonly askSent: boolean;
    };

export interface StepFillController {
  /** A reply for a step message, or null when the message is not one of ours. */
  handle(raw: unknown, sender: MessageSender): Promise<unknown>;
  readonly sessions: SessionStore;
}

const isStepType = (raw: unknown): boolean => {
  const t = (raw as { type?: unknown } | null)?.type;
  return typeof t === 'string' && t.startsWith('step.');
};

type Base = WatchDeps &
  Pick<StepFillDeps, 'appOrigin' | 'openTab'> & {
    end(tabId: number, r: 'check' | 'stopped' | 'off_tenant'): Promise<void>;
  };

async function stateOf(base: Base, tabId: number): Promise<StepState> {
  const url = await pageUrl(base, tabId);
  const place = url === null ? null : stepPlaceOf(url, base.target);
  if (url === null || place === null) return { kind: 'none' };
  if (place.script === null || !base.scripts.includes(place.script))
    return { kind: 'not_yet', system: place.system };
  if (!(await hasSitePermission(base, url)))
    return { kind: 'ask', system: place.system, origins: place.origins };
  const s = await base.sessions.get(tabId);
  return {
    kind: 'ready',
    system: place.system,
    watching: s !== null && s.filledAt !== null,
    askSent: s?.askSent === true,
  };
}

/** The person's answer to the browser's question, for the audit record. */
async function permissionOf(base: Base, tabId: number, granted: boolean) {
  const url = await pageUrl(base, tabId);
  const place = url === null ? null : stepPlaceOf(url, base.target);
  if (place === null) return { recorded: false };
  await base.api
    .call(extensionStepFillPermission, { body: { system: place.system, granted } })
    .catch(() => undefined);
  return { recorded: true };
}

/** The notice was read: recorded on the server, then the press goes on. */
async function noticeRead(
  base: Base,
  tabId: number,
): Promise<PressReply | { ok: false; reason: string }> {
  const s = await base.sessions.get(tabId);
  if (s === null) return { ok: false, reason: 'no_session' };
  try {
    await base.api.call(extensionStepFillNotice, {
      body: { system: s.system, version: s.noticeVersion },
    });
  } catch (err) {
    return { ok: false, reason: apiFailure(err) };
  }
  // A Stop while the server answered is not undone (Security, part 4).
  if (!(await stillOpen(base.sessions, tabId, s))) return { ok: false, reason: 'session_ended' };
  await base.sessions.put(tabId, { ...s, noticeSeen: true });
  return press(base, tabId);
}

async function fromPanel(base: Base, msg: StepPanelMessage): Promise<unknown> {
  switch (msg.type) {
    case 'step.state':
      return stateOf(base, msg.tabId);
    case 'step.permission':
      return permissionOf(base, msg.tabId, msg.granted);
    case 'step.press':
      return press(base, msg.tabId);
    case 'step.notice':
      return noticeRead(base, msg.tabId);
    case 'step.stop':
      await endSession(base, msg.tabId, 'stopped');
      return { stopped: true };
    case 'step.sentPage':
      return openSentPage(base, msg.tabId);
  }
}

function listen(deps: StepFillDeps, base: Base): void {
  deps.chrome.tabs.onUpdated.addListener((tabId, change) => {
    if (change.status === 'complete') void onPageLoaded(base, tabId);
  });
  deps.chrome.tabs.onRemoved.addListener((tabId) => {
    void endSession(base, tabId, 'closed_tab');
  });
  deps.chrome.permissions.onRemoved.addListener(() => {
    void onPermissionRemoved(base);
  });
}

export function createStepFill(deps: StepFillDeps): StepFillController {
  const sessions = createSessionStore(deps.chrome.storage.session);
  const watch: WatchDeps = {
    chrome: deps.chrome,
    api: deps.api,
    target: deps.target,
    sessions,
    now: deps.now,
    scripts: stepScriptsFor(deps.target),
    changed: (tabId) => {
      void deps.chrome.runtime.sendMessage({ type: 'step.changed', tabId }).catch(() => undefined);
    },
  };
  const base: Base = {
    ...watch,
    appOrigin: deps.appOrigin,
    openTab: (url) => deps.openTab(url),
    end: (tabId, r) => endSession(watch, tabId, r),
  };
  const panelUrl = deps.chrome.runtime.getURL('sidepanel.html');

  const handle = async (raw: unknown, sender: MessageSender): Promise<unknown> => {
    if (!isStepType(raw) || sender.id !== deps.chrome.runtime.id) return null;
    if (sender.tab === undefined) {
      if (sender.url !== panelUrl) return { error: 'rejected' };
      const msg = StepPanelMessage.safeParse(raw);
      return msg.success ? fromPanel(base, msg.data) : { error: 'rejected' };
    }
    // A step script in the top frame of a tab with a session: the person pressed something.
    const tabId = sender.tab.id;
    const place = sender.url === undefined ? null : stepPlaceOf(sender.url, deps.target);
    if (tabId === undefined || sender.frameId !== 0 || place === null) return { error: 'rejected' };
    if (!StepScriptMessage.safeParse(raw).success) return { error: 'rejected' };
    await onPressed(base, tabId, place.system);
    return { ok: true };
  };

  listen(deps, base);
  return { handle, sessions };
}
