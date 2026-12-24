'use server';

/**
 * Server actions for the phone hand-off pages (T-902). Each one takes the request the page read
 * from its fragment and checks it again against `MOBILE_REDIRECT_URIS` by exact string match; an
 * earlier render or call is never trusted. Results are a closed set the page turns into text.
 */
import { cookies } from 'next/headers';
import {
  completePhoneStepUp,
  type Handoff,
  type HandoffKind,
  mobileRedirectAllowlist,
  parseHandoff,
  PENDING_COOKIE,
  PENDING_MAX_AGE_S,
  encodePending,
  returnUrl,
  startPhonePairing,
} from '../../lib/mobile-pair.js';
import { parseSetCookie } from '../../lib/set-cookie.js';
import { getSession } from '../../lib/session.js';
import { serverDeps } from '../../lib/server-api.js';
import { startStepUp, verifyStepUp } from '../../lib/support-api.js';

export type HandoffParams = Readonly<Record<string, string>>;

export type HandoffStep =
  /** The request is fine and the visitor is signed in. */
  | { readonly status: 'ready'; readonly deviceLabel: string | null }
  /** Go here (sign-in, or a step-up re-auth); the request waits in the pending cookie. */
  | { readonly status: 'sign_in'; readonly to: string }
  /** Enter the authenticator code for this challenge. */
  | { readonly status: 'code'; readonly challengeId: string }
  /** Done: go back to the app on this allowlisted link. */
  | { readonly status: 'return'; readonly url: string }
  | { readonly status: 'error'; readonly reason: string };

const allow = () => mobileRedirectAllowlist(process.env.MOBILE_REDIRECT_URIS);

function checked(kind: HandoffKind, params: unknown): Handoff | null {
  if (typeof params !== 'object' || params === null) return null;
  const parsed = parseHandoff(kind, params as Record<string, unknown>, allow());
  return parsed.ok ? parsed.handoff : null;
}

/** Keeps the checked request across a sign-in round trip (completeSignIn consumes it). */
async function rememberFor(h: Handoff, to: string): Promise<HandoffStep> {
  (await cookies()).set(PENDING_COOKIE, encodePending(h), {
    path: '/',
    httpOnly: true,
    secure: true,
    sameSite: 'lax',
    maxAge: PENDING_MAX_AGE_S,
  });
  return { status: 'sign_in', to };
}

/** Sets the API's cookies on the browser: the step-up grant, or a hand-off session's sign-out. */
async function applyCookies(setCookies: readonly string[]): Promise<void> {
  const jar = await cookies();
  for (const raw of setCookies) {
    const c = parseSetCookie(raw);
    if (c === null) continue;
    jar.set(c.name, c.value, {
      path: c.path,
      httpOnly: c.httpOnly,
      secure: c.secure,
      ...(c.sameSite ? { sameSite: c.sameSite } : {}),
      ...(c.maxAge === undefined ? {} : { maxAge: c.maxAge }),
    });
  }
}

/** Who is signing in decides the next step. A pending account link must be settled on web first. */
async function signedIn(h: Handoff): Promise<HandoffStep | null> {
  const session = await getSession();
  if (session === null) return rememberFor(h, '/auth/login?flow=mobile');
  if (session.linkPending) return { status: 'error', reason: 'link_pending' };
  return null;
}

export async function openHandoffAction(
  kind: HandoffKind,
  params: HandoffParams,
): Promise<HandoffStep> {
  const h = checked(kind, params);
  if (h === null) return { status: 'error', reason: 'invalid' };
  return (
    (await signedIn(h)) ?? {
      status: 'ready',
      deviceLabel: h.kind === 'pair' ? h.deviceLabel : null,
    }
  );
}

export async function approvePairAction(
  params: HandoffParams,
  label: string,
): Promise<HandoffStep> {
  const h = checked('pair', params);
  if (h === null || h.kind !== 'pair') return { status: 'error', reason: 'invalid' };
  const gate = await signedIn(h);
  if (gate !== null) return gate;
  const deviceLabel = label.trim().slice(0, 80) || h.deviceLabel || 'Phone';
  const res = await startPhonePairing(await serverDeps(), h, deviceLabel);
  await applyCookies(res.setCookies);
  if (res.ok) return { status: 'return', url: returnUrl(h, { code: res.value.code }) };
  // Pairing needs a sign-in from the last 5 minutes: sign in again, then come back.
  if (res.reason === 'step_up_required') return rememberFor(h, '/auth/login?stepUp=true');
  return { status: 'error', reason: res.reason };
}

export async function declineAction(
  kind: HandoffKind,
  params: HandoffParams,
): Promise<HandoffStep> {
  const h = checked(kind, params);
  if (h === null) return { status: 'error', reason: 'invalid' };
  // A decline needs no session, but it still waits on nothing: a server action must be async.
  await Promise.resolve();
  return { status: 'return', url: returnUrl(h, { error: 'access_denied' }) };
}

/** Passkey: a step-up sign-in on this browser, which comes back here. */
export async function passkeyStepUpAction(params: HandoffParams): Promise<HandoffStep> {
  const h = checked('step-up', params);
  if (h === null) return { status: 'error', reason: 'invalid' };
  return (await signedIn(h)) ?? rememberFor(h, '/auth/login?stepUp=true');
}

/** Authenticator app: start a challenge for the code form. */
export async function codeStepUpAction(params: HandoffParams): Promise<HandoffStep> {
  const h = checked('step-up', params);
  if (h === null) return { status: 'error', reason: 'invalid' };
  const gate = await signedIn(h);
  if (gate !== null) return gate;
  const res = await startStepUp(await serverDeps());
  return res.ok
    ? { status: 'code', challengeId: res.value.challengeId }
    : { status: 'error', reason: res.reason };
}

/**
 * Trades the ticket for the app's code with the step-up grant the browser already holds (a passkey
 * step-up that just came back). With no grant, the API refuses it as step_up_required.
 */
export async function completeStepUpAction(params: HandoffParams): Promise<HandoffStep> {
  const h = checked('step-up', params);
  if (h === null || h.kind !== 'step-up') return { status: 'error', reason: 'invalid' };
  const gate = await signedIn(h);
  if (gate !== null) return gate;
  return tradeTicket(h, '');
}

/** Verifies the authenticator code first, then trades the ticket with the grant it returned. */
export async function codeVerifyStepUpAction(
  params: HandoffParams,
  challengeId: string,
  code: string,
): Promise<HandoffStep> {
  const h = checked('step-up', params);
  if (h === null || h.kind !== 'step-up') return { status: 'error', reason: 'invalid' };
  if (!/^\d{6}$/.test(code) || !/^[A-Za-z0-9_-]{1,128}$/.test(challengeId))
    return { status: 'error', reason: 'invalid' };
  const gate = await signedIn(h);
  if (gate !== null) return gate;
  const verified = await verifyStepUp(await serverDeps(), challengeId, code);
  if (!verified.ok) return { status: 'error', reason: verified.reason };
  await applyCookies(verified.value.setCookies);
  return tradeTicket(h, verified.value.cookieHeader);
}

/** The API decides: it accepts the ticket only with a fresh step-up grant for this session. */
async function tradeTicket(
  h: Extract<Handoff, { kind: 'step-up' }>,
  stepUpCookie: string,
): Promise<HandoffStep> {
  const res = await completePhoneStepUp(await serverDeps(), h, stepUpCookie);
  await applyCookies(res.setCookies);
  if (res.ok) return { status: 'return', url: returnUrl(h, { code: res.value.code }) };
  return { status: 'error', reason: res.reason };
}
