/**
 * The public unsubscribe call (T-717 section 5). The token in the link is the only credential, so
 * the call carries no cookies and the answer is always "ok" for a well-formed token: the page
 * cannot be used to learn which tokens exist.
 */
import { newTraceparent } from '@autopilot/app-client';
import { ApiError, callRoute, notifyUnsubscribe, UNSUBSCRIBE_KINDS } from '@autopilot/contracts';

import type { SignRequest } from './client-assertion.js';

export type UnsubscribeKind = (typeof UNSUBSCRIBE_KINDS)[number];
export const TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;

/** A kind from the link, or 'all' for anything else: an odd link never unsubscribes less. */
export function kindFromQuery(raw: string | null | undefined): UnsubscribeKind {
  return UNSUBSCRIBE_KINDS.find((k) => k === raw) ?? 'all';
}

export const KIND_LABEL: Readonly<Record<UnsubscribeKind, string>> = {
  needs_you: 'needs-you',
  interview: 'interview',
  status_change: 'status-change',
  digest: 'daily digest',
  all: 'all',
};

/**
 * The API limits per visitor and sees only this server, so the call carries the signed client
 * assertion (T-802, `client-assertion.ts`); the web no longer forwards X-Forwarded-For.
 */
export async function sendUnsubscribe(
  apiOrigin: string | undefined,
  token: string,
  kind: UnsubscribeKind,
  fetchImpl?: typeof fetch,
  sign?: SignRequest,
  /** T-805: the render's trace id (`renderTraceOf(headers)`), so this call joins the render's trace. */
  traceId?: string,
): Promise<'ok' | 'invalid' | 'unavailable'> {
  if (apiOrigin === undefined) return 'unavailable';
  if (!TOKEN_PATTERN.test(token)) return 'invalid';
  try {
    await callRoute(
      notifyUnsubscribe,
      { body: { token, kind } },
      {
        baseUrl: apiOrigin,
        getAuth: () => ({
          traceparent: newTraceparent((n) => crypto.getRandomValues(new Uint8Array(n)), traceId),
        }),
        ...(sign ? { signRequest: sign } : {}),
        ...(fetchImpl ? { fetch: fetchImpl } : {}),
      },
    );
    return 'ok';
  } catch (err) {
    return err instanceof ApiError && err.body.error.code === 'invalid_request'
      ? 'invalid'
      : 'unavailable';
  }
}
