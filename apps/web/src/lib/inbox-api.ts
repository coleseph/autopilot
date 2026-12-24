/**
 * Server-side calls for the Inbox screen (T-723, T-504): Gmail status, connect, mode, recent
 * triage activity with undo, and disconnect. Google's consent URL comes from the API; nothing here
 * reads mail.
 */
import {
  callRoute,
  gmailActivity,
  gmailConnectComplete,
  gmailConnectStart,
  gmailDisconnect,
  gmailModePut,
  gmailStatus,
  gmailUndo,
  type GmailStatus,
} from '@autopilot/contracts';
import { call, type Outcome, type SupportApiDeps } from './support-api.js';
import type { GmailActivity, GmailModeValue } from './inbox-view.js';

export interface InboxData {
  readonly status: GmailStatus;
  readonly activity: readonly GmailActivity[];
}

export function loadInbox(deps: SupportApiDeps): Promise<Outcome<InboxData>> {
  return call(deps, async (opts) => {
    const status = await callRoute(gmailStatus, undefined, opts);
    if (!status.connected) return { status, activity: [] };
    const { items } = await callRoute(gmailActivity, { query: { limit: 25 } }, opts);
    return { status, activity: items };
  });
}

export function startConnect(deps: SupportApiDeps): Promise<Outcome<string>> {
  return call(deps, async (opts) => (await callRoute(gmailConnectStart, undefined, opts)).url);
}

export function completeConnect(
  deps: SupportApiDeps,
  code: string,
  state: string,
): Promise<Outcome<GmailStatus>> {
  return call(deps, (opts) => callRoute(gmailConnectComplete, { body: { code, state } }, opts));
}

export function setMode(deps: SupportApiDeps, mode: GmailModeValue): Promise<Outcome<GmailStatus>> {
  return call(deps, (opts) => callRoute(gmailModePut, { body: { mode } }, opts));
}

/** Undoes one action; the result says what happened to the application the email moved (T-728). */
export function undoActivity(
  deps: SupportApiDeps,
  eventId: string,
): Promise<Outcome<'reverted' | 'kept' | 'none'>> {
  return call(
    deps,
    async (opts) => (await callRoute(gmailUndo, { params: { eventId } }, opts)).application,
  );
}

export function disconnectGmail(deps: SupportApiDeps): Promise<Outcome<true>> {
  return call(deps, async (opts) => {
    await callRoute(gmailDisconnect, undefined, opts);
    return true as const;
  });
}
