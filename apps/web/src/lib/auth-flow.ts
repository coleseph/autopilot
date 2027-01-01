/**
 * Browser sign-in through the API (T-103, T-110). The API owns every cookie (`__Host-ap_*`); these
 * handlers only carry them between the browser and the API. The WorkOS redirect URI must be this
 * app's `/auth/callback`, so the host-only cookies the API sets land on the web origin.
 */
import { authCallback, authInvite, authSignIn, WORKOS_AUTHORIZE_URL } from '@autopilot/contracts';
import { forwardedCookies } from './api-session.js';
import { signerFor } from './client-assertion.js';
import { consumePending, PENDING_COOKIE, pendingCookie, resumeLocation } from './mobile-pair.js';
import { mobileRedirectAllowlist } from './mobile-redirects.js';
import { cookieValue } from './web-transport.js';

export interface AuthFlowDeps {
  readonly apiOrigin: string | undefined;
  readonly fetch?: typeof fetch;
  /** `MOBILE_REDIRECT_URIS`: a phone hand-off's pending request is checked against it (T-902). */
  readonly mobileRedirectUris?: string | undefined;
}

/** Where each completed sign-in goes. The app shell's guard then handles a pending link. */
export const DESTINATIONS = {
  signed_in: '/',
  link_pending: '/',
  step_up_complete: '/',
  totp_required: '/?step_up=totp',
  invite_required: '/login?reason=invite',
} as const;

/** Redirect with the API's Set-Cookie headers carried over unchanged. */
function redirect(to: string, request: Request, setCookies: readonly string[]): Response {
  const res = new Response(null, {
    status: 303,
    headers: { location: new URL(to, request.url).href, 'cache-control': 'no-store' },
  });
  for (const c of setCookies) res.headers.append('set-cookie', c);
  return res;
}

const failed = (request: Request, reason: string, cookies: readonly string[] = []) =>
  redirect(`/login?reason=${reason}`, request, cookies);

/**
 * For a form post: a relative `location` stays on the origin the browser posted to. Building it
 * from `request.url` can name another host, which `form-action 'self'` blocks.
 */
function seeOther(path: string, setCookies: readonly string[] = []): Response {
  const res = new Response(null, {
    status: 303,
    headers: { location: path, 'cache-control': 'no-store' },
  });
  for (const c of setCookies) res.headers.append('set-cookie', c);
  return res;
}

/** The only page outside this app that sign-in may send the browser to (ASVS V3.7.2). */
const PROVIDER_AUTHORIZE = new URL(WORKOS_AUTHORIZE_URL);

/**
 * `GET /auth/login`: asks the API for the authorization URL and keeps its state cookie. Default
 * deny: anything that is not the provider's authorize endpoint is refused. The one exception is
 * local development (`pnpm dev:stack`): the dev sign-in provider sends the browser straight back to
 * this app's own callback on a localhost http origin.
 */
function allowedTarget(target: URL, self: URL): boolean {
  if (target.username !== '' || target.password !== '') return false;
  if (target.origin === PROVIDER_AUTHORIZE.origin)
    return target.pathname === PROVIDER_AUTHORIZE.pathname;
  const loopback = self.hostname === 'localhost' || self.hostname === '127.0.0.1';
  return loopback && target.origin === self.origin && target.pathname === '/auth/callback';
}

export async function startSignIn(request: Request, deps: AuthFlowDeps): Promise<Response> {
  if (deps.apiOrigin === undefined) return failed(request, 'unavailable');
  const params = new URL(request.url).searchParams;
  // Closed values only: a phone hand-off sign-in (T-902) and a step-up re-auth.
  const query = new URLSearchParams({
    ...(params.get('stepUp') === 'true' ? { stepUp: 'true' } : {}),
    ...(params.get('flow') === 'mobile' ? { flow: 'mobile' } : {}),
  }).toString();
  const doFetch = deps.fetch ?? fetch;
  try {
    const res = await doFetch(
      `${deps.apiOrigin}${authSignIn.path}${query === '' ? '' : `?${query}`}`,
      {
        headers: {
          cookie: forwardedCookies(request.headers.get('cookie') ?? ''),
          ...signerFor(request.headers)('GET', authSignIn.path),
        },
      },
    );
    if (!res.ok) return failed(request, 'unavailable');
    const parsed = authSignIn.response.safeParse(await res.json());
    if (!parsed.success) return failed(request, 'unavailable');
    const target = new URL(parsed.data.authorizationUrl);
    if (!allowedTarget(target, new URL(request.url))) return failed(request, 'unavailable');
    const out = new Response(null, {
      status: 303,
      headers: { location: target.href, 'cache-control': 'no-store' },
    });
    for (const c of res.headers.getSetCookie()) out.headers.append('set-cookie', c);
    return out;
  } catch {
    return failed(request, 'unavailable');
  }
}

/**
 * `POST /auth/invite` (T-991): hands the typed code to the API, which keeps only its hash in a
 * cookie, then returns to `/login`, whose link starts the sign-in. It must not redirect on to the
 * provider: the browser applies `form-action 'self'` to every redirect after a form post. The code
 * is in the request body, never in an address or a log.
 */
export async function enterInvite(request: Request, deps: AuthFlowDeps): Promise<Response> {
  if (deps.apiOrigin === undefined) return seeOther('/login?reason=unavailable');
  const form = await request.formData();
  const code = form.get('code');
  // T-902: a phone hand-off stays one through this step. A closed value, never the typed text.
  const flow = form.get('flow') === 'mobile' ? '&flow=mobile' : '';
  const back = (reason: string, cookies: readonly string[] = []) =>
    seeOther(`/login?reason=${reason}${flow}`, cookies);
  if (typeof code !== 'string' || code.trim() === '' || code.length > 64) return back('invite');
  const doFetch = deps.fetch ?? fetch;
  try {
    const res = await doFetch(`${deps.apiOrigin}${authInvite.path}`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        cookie: forwardedCookies(request.headers.get('cookie') ?? ''),
        ...signerFor(request.headers)('POST', authInvite.path),
      },
      body: JSON.stringify({ code }),
    });
    if (!res.ok) return back('unavailable');
    return back('invite_ready', res.headers.getSetCookie());
  } catch {
    return back('unavailable');
  }
}

/**
 * `GET /auth/callback`: WorkOS sends the browser here with `code` and `state`. They go to the API
 * together with the state cookie; the API's session cookies come back and are set on this origin.
 * No error detail from the API is ever put in the URL.
 */
export async function completeSignIn(request: Request, deps: AuthFlowDeps): Promise<Response> {
  const url = new URL(request.url);
  const code = url.searchParams.get('code');
  const state = url.searchParams.get('state');
  if (deps.apiOrigin === undefined) return failed(request, 'unavailable');
  if (!code || !state || code.length > 512 || state.length > 256) return failed(request, 'failed');
  const doFetch = deps.fetch ?? fetch;
  try {
    const api = new URL(authCallback.path, deps.apiOrigin);
    api.searchParams.set('code', code);
    api.searchParams.set('state', state);
    const res = await doFetch(api, {
      headers: {
        cookie: forwardedCookies(request.headers.get('cookie') ?? ''),
        ...signerFor(request.headers)('GET', authCallback.path),
      },
      redirect: 'manual',
    });
    const cookies = res.headers.getSetCookie();
    // T-902: a phone hand-off's pending request is single use, cleared on every outcome.
    const raw = cookieValue(request.headers.get('cookie') ?? '', PENDING_COOKIE);
    const handoff =
      raw === undefined
        ? null
        : consumePending(raw, mobileRedirectAllowlist(deps.mobileRedirectUris));
    if (raw !== undefined) cookies.push(pendingCookie(null));
    if (!res.ok) return failed(request, 'failed', cookies);
    const parsed = authCallback.response.safeParse(await res.json());
    if (!parsed.success) return failed(request, 'failed', cookies);
    const { status, keep } = parsed.data;
    // T-991: no account yet, so the hand-off waits for the next try, with a code.
    if (handoff !== null && status === 'invite_required')
      return redirect(`${DESTINATIONS.invite_required}&flow=mobile`, request, [
        ...res.headers.getSetCookie(),
        pendingCookie(handoff),
      ]);
    // Back to the hand-off page, unless the account link must be confirmed first.
    if (handoff !== null && status !== 'link_pending')
      return redirect(resumeLocation(handoff), request, cookies);
    // T-869: this browser said something before signing in, so the person decides about it first.
    return redirect(
      status === 'signed_in' && keep ? '/keep' : DESTINATIONS[status],
      request,
      cookies,
    );
  } catch {
    return failed(request, 'unavailable');
  }
}
