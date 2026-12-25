/**
 * Server-side calls for the Inbox screen (T-723, T-504). The shared calls (status, mode, activity,
 * undo, disconnect) live in `@autopilot/app-client/inbox` (T-905); web adds the browser connect, whose
 * consent URL comes from the API. Nothing here reads mail.
 */
import * as api from '@autopilot/app-client/inbox';
import type { GmailModeValue } from '@autopilot/app-client/inbox';
import {
  callRoute,
  gmailConnectComplete,
  gmailConnectStart,
  type GmailStatus,
} from '@autopilot/contracts';
import { call, type Outcome, type SupportApiDeps } from './support-api.js';

export type { InboxData } from '@autopilot/app-client/inbox';

export function loadInbox(deps: SupportApiDeps): Promise<Outcome<api.InboxData>> {
  return api.loadInbox((fn) => call(deps, fn));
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
  return api.setMode((fn) => call(deps, fn), mode);
}

/** Undoes one action; the result says what happened to the application the email moved (T-728). */
export function undoActivity(
  deps: SupportApiDeps,
  eventId: string,
): Promise<Outcome<'reverted' | 'kept' | 'none'>> {
  return api.undoActivity((fn) => call(deps, fn), eventId);
}

export function disconnectGmail(deps: SupportApiDeps): Promise<Outcome<true>> {
  return api.disconnectGmail((fn) => call(deps, fn));
}
