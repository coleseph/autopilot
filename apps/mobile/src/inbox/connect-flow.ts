/**
 * Connect Gmail on the phone (T-926, docs/design/T-926.md). The app never holds a Google code or
 * token: it asks the API for a hand-off link, opens it in the system browser session (ephemeral on
 * iOS), and finishes with its pairing, the PKCE verifier it kept in memory and the one-time return
 * nonce the claimed app link carries. A browser that closes with no answer drops the flow.
 */
import type { Call, FailureReason, Outcome } from '@autopilot/app-client';
import {
  callRoute,
  gmailConnectCancelMobile,
  gmailConnectCompleteMobile,
  gmailConnectStartMobile,
  type GmailMobileResult,
} from '@autopilot/contracts';
import { GMAIL_RETURN_PATH } from '../config/variants';
import { newPkce } from '../session/pkce';
import type { Browser, Crypto } from '../session/ports';

export type ConnectOutcome =
  | { readonly kind: 'connected' }
  | { readonly kind: 'declined' }
  | { readonly kind: 'cancelled' }
  | { readonly kind: 'failed'; readonly reason: FailureReason | 'bad_link' };

export interface ConnectDeps {
  readonly browser: Browser;
  readonly crypto: Crypto;
  readonly call: Call;
  /** The web origin that serves the hand-off page and the claimed return link. */
  readonly webOrigin: string;
  /** Reason codes only; never a URL, state, verifier or nonce. */
  readonly log?: (event: string, detail?: string) => void;
}

// The three phone-only routes (T-926). They live here, not in app-client, because the web never
// calls them: app-client holds what both clients share.
const startPhoneConnect = (
  call: Call,
  clientChallenge: string,
): Promise<Outcome<{ url: string; state: string }>> =>
  call((opts) => callRoute(gmailConnectStartMobile, { body: { clientChallenge } }, opts));

const completePhoneConnect = (
  call: Call,
  body: { state: string; clientVerifier: string; returnNonce: string },
): Promise<Outcome<GmailMobileResult>> =>
  call((opts) => callRoute(gmailConnectCompleteMobile, { body }, opts));

const cancelPhoneConnect = (call: Call, state: string): Promise<Outcome<true>> =>
  call(async (opts) => {
    await callRoute(gmailConnectCancelMobile, { body: { state } }, opts);
    return true as const;
  });

const TICKET = /^[A-Za-z0-9_-]{32}$/;
const NONCE = /^[A-Za-z0-9_-]{43}$/;

/** The hand-off page the API named, only if it is on our own web origin with one ticket and nothing else. */
function handOffUrl(raw: string, webOrigin: string): string | null {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return null;
  }
  if (u.origin !== webOrigin || u.pathname !== '/m/gmail-start' || u.hash !== '') return null;
  const t = u.searchParams.get('t');
  return u.search === `?t=${t ?? ''}` && t !== null && TICKET.test(t) ? raw : null;
}

/** The return nonce, only from our own claimed link; anything else is not an answer. */
function nonceFromReturn(raw: string, webOrigin: string): string | null {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return null;
  }
  if (u.origin !== webOrigin || u.pathname !== GMAIL_RETURN_PATH || u.hash !== '') return null;
  const r = u.searchParams.get('r');
  return u.search === `?r=${r ?? ''}` && r !== null && NONCE.test(r) ? r : null;
}

export async function connectGmail(deps: ConnectDeps): Promise<ConnectOutcome> {
  const { browser, crypto, call, webOrigin, log } = deps;
  const pkce = await newPkce(crypto);
  const started = await startPhoneConnect(call, pkce.challenge);
  if (!started.ok) return { kind: 'failed', reason: started.reason };
  const { state } = started.value;
  const drop = async (): Promise<void> => {
    // Best effort: the API deletes the flow when the same pairing asks, and its TTL does it anyway.
    await cancelPhoneConnect(call, state).catch(() => undefined);
  };
  const page = handOffUrl(started.value.url, webOrigin);
  if (page === null) {
    log?.('inbox.connect', 'bad_url');
    await drop();
    return { kind: 'failed', reason: 'bad_link' };
  }
  const returnUrl = `${webOrigin}${GMAIL_RETURN_PATH}`;
  const result = await browser.openAuthSession(page, returnUrl, { ephemeral: true });
  if (result.type !== 'success') {
    log?.('inbox.connect', 'cancelled');
    await drop();
    return { kind: 'cancelled' };
  }
  const nonce = nonceFromReturn(result.url, webOrigin);
  if (nonce === null) {
    log?.('inbox.connect', 'bad_return');
    await drop();
    return { kind: 'failed', reason: 'bad_link' };
  }
  const done = await completePhoneConnect(call, {
    state,
    clientVerifier: pkce.verifier,
    returnNonce: nonce,
  });
  if (!done.ok) return { kind: 'failed', reason: done.reason };
  return { kind: done.value.declined ? 'declined' : 'connected' };
}
