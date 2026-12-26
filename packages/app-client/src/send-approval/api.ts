/**
 * Calls for the send approval (T-955, docs/design/T-955.md sections 5 and 7). Web uses all four; the
 * phone and the extension side panel use `loadSendApproval` and `withdrawSendApproval` only. The API
 * decides everything: whether text is current, what widens, and whether a step-up is needed.
 */
import {
  ApiError,
  callRoute,
  sendApprovalGet,
  sendApprovalGrant,
  sendApprovalNarrow,
  sendApprovalWithdraw,
  type SendApprovalClient,
  type SendApprovalView,
  type SendApprovalWithdrawn,
  type SendScope,
} from '@autopilot/contracts';
import type { Call } from '../call.js';
import type { Outcome } from '../outcome.js';

export type { SendApprovalView, SendApprovalWithdrawn };

export function loadSendApproval(call: Call): Promise<Outcome<SendApprovalView>> {
  return call((opts) => callRoute(sendApprovalGet, undefined, opts));
}

/**
 * Turns sending on, or widens it. `version` is the text version the person read. A 409 comes back as
 * the value `'stale'` (`stale_text`: the wording moved while the page was open, or `not_widening`),
 * so the page can tell it from a rate limit. Always needs a step-up, which the caller's `Call` carries.
 */
export function grantSendApproval(
  call: Call,
  body: {
    readonly version: number;
    readonly scope: SendScope;
    readonly client: SendApprovalClient;
  },
): Promise<Outcome<SendApprovalView | 'stale'>> {
  return call(async (opts) => {
    try {
      return await callRoute(sendApprovalGrant, { body }, opts);
    } catch (err) {
      if (err instanceof ApiError && err.body.error.code === 'conflict') return 'stale' as const;
      throw err;
    }
  });
}

/** Narrows the active approval. Never needs a step-up; the API refuses any widening field. */
export function narrowSendApproval(
  call: Call,
  scope: SendScope,
  client: SendApprovalClient,
): Promise<Outcome<SendApprovalView | 'stale'>> {
  return call(async (opts) => {
    try {
      return await callRoute(sendApprovalNarrow, { body: { scope, client } }, opts);
    } catch (err) {
      if (err instanceof ApiError && err.body.error.code === 'conflict') return 'stale' as const;
      throw err;
    }
  });
}

/** Stops automatic sending. No step-up. Nothing active is a 404, which comes back as `not_found`. */
export function withdrawSendApproval(
  call: Call,
  client: SendApprovalClient,
): Promise<Outcome<SendApprovalWithdrawn>> {
  return call((opts) => callRoute(sendApprovalWithdraw, { query: { client } }, opts));
}
