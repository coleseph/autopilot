/**
 * Calls for the Inbox screen (T-723, T-504), moved from apps/web/src/lib/inbox-api.ts (T-905): Gmail
 * status with recent triage activity, the sorting mode, undo, and disconnect. Connecting is not here:
 * the web and the phone each start consent their own way (T-926). Nothing here reads mail.
 */
import {
  callRoute,
  gmailActivity,
  gmailDisconnect,
  gmailModePut,
  gmailStatus,
  gmailUndo,
  type GmailStatus,
} from '@autopilot/contracts';
import type { Call } from '../call.js';
import type { Outcome } from '../outcome.js';
import type { GmailActivity, GmailModeValue } from './view.js';

export type { GmailStatus };

export interface InboxData {
  readonly status: GmailStatus;
  readonly activity: readonly GmailActivity[];
}

export function loadInbox(call: Call): Promise<Outcome<InboxData>> {
  return call(async (opts) => {
    const status = await callRoute(gmailStatus, undefined, opts);
    if (!status.connected) return { status, activity: [] };
    const { items } = await callRoute(gmailActivity, { query: { limit: 25 } }, opts);
    return { status, activity: items };
  });
}

export function setMode(call: Call, mode: GmailModeValue): Promise<Outcome<GmailStatus>> {
  return call((opts) => callRoute(gmailModePut, { body: { mode } }, opts));
}

/** Undoes one action; the result says what happened to the application the email moved (T-728). */
export function undoActivity(
  call: Call,
  eventId: string,
): Promise<Outcome<'reverted' | 'kept' | 'none'>> {
  return call(
    async (opts) => (await callRoute(gmailUndo, { params: { eventId } }, opts)).application,
  );
}

export function disconnectGmail(call: Call): Promise<Outcome<true>> {
  return call(async (opts) => {
    await callRoute(gmailDisconnect, undefined, opts);
    return true as const;
  });
}
