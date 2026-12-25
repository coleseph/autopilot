/**
 * Web side of the phone hand-off (T-902, docs/design/T-901.md sections 2.1 to 2.3, T7).
 *
 * The app never shows a sign-in form. It opens these pages in the system browser session:
 *   /m/pair     sign in, name the phone, issue a one-time pairing code
 *   /m/step-up  confirm it is you, then trade the API's ticket for a one-time step-up code
 * and the browser goes back to the app over a claimed HTTPS link (`MOBILE_REDIRECT_URIS`, served
 * as /m/callback on this host). Secrets never sit in a URL the server sees: the app puts its
 * request in the fragment, the page reads it in the browser and posts it to a server action, and
 * the return link carries `code` and `state` in its fragment too. So codes, tickets and `state`
 * stay out of access logs, caches and Referer (the /m/ pages also send no-store and no-referrer).
 *
 * The redirect target must equal one allowlist entry exactly, checked on every server action,
 * never trusted from an earlier render. The API checks the same list again when it mints a code.
 */
import { authMobilePairStart, authMobileStepUpComplete, callRoute } from '@autopilot/contracts';
import { mobileRedirectAllowlist } from './mobile-redirects.js';
import { call, type Outcome, type SupportApiDeps } from './support-api.js';

export { mobileRedirectAllowlist };

const CHALLENGE = /^[A-Za-z0-9_-]{43}$/;
const STATE = /^[A-Za-z0-9_-]{22,128}$/;
/** The API's ticket: 32 random bytes, base64url. */
const TICKET = /^[A-Za-z0-9_-]{43}$/;
// eslint-disable-next-line no-control-regex -- rejecting control characters is the point
const CONTROL = /[\u0000-\u001f\u007f]/;
import type { HandoffKind } from './mobile-pair-text.js';

export type { HandoffKind };
export { handoffFailureText, HANDOFF_FAILURE_TEXT } from './mobile-pair-text.js';

export type Handoff =
  | {
      readonly kind: 'pair';
      readonly redirectUri: string;
      readonly codeChallenge: string;
      readonly state: string;
      /** The app's own name for this phone (display and default only), or null. */
      readonly deviceLabel: string | null;
    }
  | {
      readonly kind: 'step-up';
      readonly redirectUri: string;
      readonly ticket: string;
      readonly state: string;
    };

export type HandoffResult =
  | { readonly ok: true; readonly handoff: Handoff }
  | { readonly ok: false; readonly reason: 'invalid' | 'redirect_not_allowed' };

type Params = Readonly<Record<string, unknown>>;
const str = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined);

/** Checks one hand-off request against the allowlist. Used on every server action. */
export function parseHandoff(
  kind: HandoffKind,
  params: Params,
  allow: ReadonlySet<string>,
): HandoffResult {
  const redirectUri = str(params.redirect_uri);
  if (redirectUri === undefined || !allow.has(redirectUri))
    return { ok: false, reason: 'redirect_not_allowed' };
  const state = str(params.state);
  if (state === undefined || !STATE.test(state)) return { ok: false, reason: 'invalid' };
  if (kind === 'step-up') {
    const ticket = str(params.t);
    if (ticket === undefined || !TICKET.test(ticket)) return { ok: false, reason: 'invalid' };
    return { ok: true, handoff: { kind, redirectUri, ticket, state } };
  }
  const codeChallenge = str(params.code_challenge);
  if (codeChallenge === undefined || !CHALLENGE.test(codeChallenge))
    return { ok: false, reason: 'invalid' };
  const label = str(params.device_label)?.trim();
  const deviceLabel =
    label !== undefined && label.length > 0 && label.length <= 80 && !CONTROL.test(label)
      ? label
      : null;
  return { ok: true, handoff: { kind, redirectUri, codeChallenge, state, deviceLabel } };
}

/** The hand-off's fields under the names the app sends, for re-checking. */
function asParams(h: Handoff): Record<string, string> {
  const base = { redirect_uri: h.redirectUri, state: h.state };
  if (h.kind === 'step-up') return { ...base, t: h.ticket };
  return {
    ...base,
    code_challenge: h.codeChallenge,
    ...(h.deviceLabel === null ? {} : { device_label: h.deviceLabel }),
  };
}

/**
 * The browser keeps the checked request in this cookie across the sign-in round trip, which drops
 * the fragment. It is host-only, httpOnly and short-lived, and every read checks it again in full.
 */
export const PENDING_COOKIE = '__Host-ap_m_pending';
export const PENDING_MAX_AGE_S = 600;

export function encodePending(h: Handoff): string {
  return Buffer.from(JSON.stringify({ k: h.kind, ...asParams(h) }), 'utf8').toString('base64url');
}

/** The pending request of this kind, or null if missing, of another kind or no longer allowed. */
export function decodePending(
  raw: string | undefined,
  kind: HandoffKind,
  allow: ReadonlySet<string>,
): Handoff | null {
  if (raw === undefined || raw.length > 2048) return null;
  let value: unknown;
  try {
    value = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8'));
  } catch {
    return null;
  }
  if (typeof value !== 'object' || value === null || (value as Params).k !== kind) return null;
  const parsed = parseHandoff(kind, value as Params, allow);
  return parsed.ok ? parsed.handoff : null;
}

/**
 * Where a sign-in started from a hand-off page sends the browser back: the page, with the checked
 * request in the fragment again, so the page has one way in (the fragment) and never reads the
 * cookie. The Location header's fragment is not sent back to any server.
 */
export function resumeLocation(h: Handoff): string {
  return `/m/${h.kind}#${new URLSearchParams(asParams(h)).toString()}`;
}

/**
 * The pending request, consumed: the caller always clears the cookie (single use). A cookie of an
 * unknown kind, or whose redirect is no longer allowed, gives null and the normal destination.
 */
export function consumePending(
  raw: string | undefined,
  allow: ReadonlySet<string>,
): Handoff | null {
  return decodePending(raw, 'pair', allow) ?? decodePending(raw, 'step-up', allow);
}

/** The Set-Cookie that stores the pending request, and the one that clears it. */
export function pendingCookie(h: Handoff | null): string {
  const base = `${PENDING_COOKIE}=${h === null ? '' : encodePending(h)}; Path=/; Secure; HttpOnly; SameSite=Lax`;
  return `${base}; Max-Age=${h === null ? 0 : PENDING_MAX_AGE_S}`;
}

/**
 * The claimed app link the browser goes back to. Only ever an allowlisted entry, with the result
 * in the fragment, never the query.
 */
export function returnUrl(
  h: Handoff,
  result: { readonly code: string } | { readonly error: 'access_denied' },
): string {
  const u = new URL(h.redirectUri);
  const fragment = new URLSearchParams(
    'code' in result
      ? { code: result.code, state: h.state }
      : { error: result.error, state: h.state },
  );
  u.hash = fragment.toString();
  return u.toString();
}

/** API calls that also hand back the API's Set-Cookie headers (a hand-off session's sign-out). */
async function callKeepingCookies<T>(
  deps: SupportApiDeps,
  fn: Parameters<typeof call<T>>[1],
  extraCookies = '',
): Promise<Outcome<T> & { readonly setCookies: readonly string[] }> {
  const setCookies: string[] = [];
  const base = deps.fetch ?? fetch;
  const recording: typeof fetch = async (input, init) => {
    const res = await base(input, init);
    setCookies.push(...res.headers.getSetCookie());
    return res;
  };
  const out = await call({ ...deps, fetch: recording }, fn, extraCookies);
  return { ...out, setCookies };
}

export function startPhonePairing(
  deps: SupportApiDeps,
  h: Extract<Handoff, { kind: 'pair' }>,
  deviceLabel: string,
) {
  return callKeepingCookies(deps, (opts) =>
    callRoute(
      authMobilePairStart,
      { body: { codeChallenge: h.codeChallenge, redirectUri: h.redirectUri, deviceLabel } },
      opts,
    ),
  );
}

export function completePhoneStepUp(
  deps: SupportApiDeps,
  h: Extract<Handoff, { kind: 'step-up' }>,
  stepUpCookie = '',
) {
  return callKeepingCookies(
    deps,
    (opts) =>
      callRoute(
        authMobileStepUpComplete,
        { body: { ticket: h.ticket, redirectUri: h.redirectUri } },
        opts,
      ),
    stepUpCookie,
  );
}
