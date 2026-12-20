/**
 * Web side of extension pairing (T-408 §4, TM-EXT-03).
 *
 * The extension opens `/extension/pair` with `chrome.identity.launchWebAuthFlow`. After the
 * signed-in user approves (with step-up), this page sends the browser to the extension's
 * `https://<id>.chromiumapp.org/pair` with a one-time code. The redirect target must equal one of
 * the configured `EXTENSION_REDIRECT_URIS` exactly; anything else is refused before the approval
 * screen is shown, so the code can never be sent to a website.
 */
import { authExtensionPair, callRoute } from '@autopilot/contracts';
import { call, type Outcome, type SupportApiDeps } from './support-api.js';

const REDIRECT = /^https:\/\/[a-p]{32}\.chromiumapp\.org\/pair$/;
const CHALLENGE = /^[A-Za-z0-9_-]{43}$/;
const STATE = /^[A-Za-z0-9_-]{22,128}$/;
// eslint-disable-next-line no-control-regex -- rejecting control characters is the point
const CONTROL = /[\u0000-\u001f\u007f]/;
const LABEL = /^[a-z][a-z0-9-]{0,23}$/;

/**
 * Parses `EXTENSION_REDIRECT_URIS`: comma or space separated entries `label=uri` (or a bare uri,
 * labelled "extension"). The label names the build on the approval screen, e.g.
 * `prod=https://<id>.chromiumapp.org/pair`. Malformed entries are dropped.
 */
export function redirectAllowlist(raw: string | undefined): ReadonlyMap<string, string> {
  const out = new Map<string, string>();
  for (const entry of (raw ?? '').split(/[\s,]+/)) {
    const eq = entry.indexOf('=');
    const label = eq < 0 ? 'extension' : entry.slice(0, eq);
    const uri = eq < 0 ? entry : entry.slice(eq + 1);
    if (REDIRECT.test(uri) && LABEL.test(label)) out.set(uri, label);
  }
  return out;
}

export interface PairRequest {
  readonly codeChallenge: string;
  readonly redirectUri: string;
  readonly state: string;
  /** Which build is asking (its allowlist label) and its extension id, for the approval screen. */
  readonly build: string;
  readonly extensionId: string;
  /** `prompt=reconnect` from the extension: shown copy only, never changes what is checked (T-726). */
  readonly reconnect: boolean;
  /** The extension's own label for this browser (display and default only), or null. */
  readonly deviceLabel: string | null;
}

export type PairRequestResult =
  | { readonly ok: true; readonly request: PairRequest }
  | { readonly ok: false; readonly reason: 'invalid' | 'redirect_not_allowed' };

type Params = Readonly<Record<string, string | string[] | undefined>>;
const one = (v: string | string[] | undefined) => (typeof v === 'string' ? v : undefined);

export function parsePairRequest(
  params: Params,
  allow: ReadonlyMap<string, string>,
): PairRequestResult {
  const redirectUri = one(params.redirect_uri);
  const build = redirectUri === undefined ? undefined : allow.get(redirectUri);
  if (redirectUri === undefined || build === undefined) {
    return { ok: false, reason: 'redirect_not_allowed' };
  }
  const codeChallenge = one(params.code_challenge);
  const state = one(params.state);
  if (codeChallenge === undefined || !CHALLENGE.test(codeChallenge))
    return { ok: false, reason: 'invalid' };
  if (state === undefined || !STATE.test(state)) return { ok: false, reason: 'invalid' };
  const extensionId = new URL(redirectUri).hostname.split('.')[0] ?? '';
  const label = one(params.device_label)?.trim();
  const deviceLabel =
    label !== undefined && label.length > 0 && label.length <= 80 && !CONTROL.test(label)
      ? label
      : null;
  return {
    ok: true,
    request: {
      codeChallenge,
      redirectUri,
      state,
      build,
      extensionId,
      reconnect: one(params.prompt) === 'reconnect',
      deviceLabel,
    },
  };
}

/** Where the browser goes after approval. Only ever an allowlisted extension redirect. */
export function approvedRedirect(req: PairRequest, code: string): string {
  const u = new URL(req.redirectUri);
  u.searchParams.set('code', code);
  u.searchParams.set('state', req.state);
  return u.toString();
}

/** Where the browser goes when the user declines. */
export function declinedRedirect(req: PairRequest): string {
  const u = new URL(req.redirectUri);
  u.searchParams.set('error', 'access_denied');
  u.searchParams.set('state', req.state);
  return u.toString();
}

export function pairExtension(
  deps: SupportApiDeps,
  input: { readonly codeChallenge: string; readonly deviceLabel: string },
  stepUpCookie = '',
): Promise<Outcome<{ code: string; expiresIn: number }>> {
  return call(
    deps,
    (opts) => callRoute(authExtensionPair, { body: { ...input } }, opts),
    stepUpCookie,
  );
}

/** What the pair page shows for each failure; never an API message or trace id. */
export const PAIR_FAILURE_TEXT: Readonly<Record<string, string>> = {
  signed_out: 'Your session has ended. Sign in again, then choose Connect in the extension again.',
  step_up_required: 'Confirm it is you with a code first.',
  enroll_factor: 'Add an authenticator app to your account first, then try again.',
  limit_reached: 'Too many extensions are connected. Disconnect one from your devices list first.',
  invalid: 'That did not work. Check the code and try again.',
  not_found: 'That request has expired. Choose Connect in the extension again.',
  unavailable: 'Something went wrong on our side. Try again in a moment.',
};

/** Text for a failure reason from the query string; unknown reasons get the generic text. */
export function pairFailureText(reason: string): string {
  const own = Object.hasOwn(PAIR_FAILURE_TEXT, reason) ? PAIR_FAILURE_TEXT[reason] : undefined;
  return own ?? 'Something went wrong on our side. Try again in a moment.';
}
