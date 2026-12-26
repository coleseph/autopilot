/**
 * Employer sign-in through the employer API (T-965 part 2). The API owns the `__Host-ape_*`
 * cookies; these handlers carry them between the browser and the API. The employer WorkOS client's
 * redirect URI must be this app's `/auth/callback`, so the host-only cookies land on this origin.
 * No error detail from the API is ever put in a URL.
 */
import {
  employerAuthCallback,
  employerAuthSignIn,
  employerAuthSignOut,
  WORKOS_AUTHORIZE_URL,
} from '@autopilot/contracts/employer';
import {
  cookieValue,
  CSRF_COOKIE,
  employerSetCookies,
  forwardedCookies,
  sameOrigin,
} from './api.js';
import { assertionHeader } from './client-assertion.js';

export interface AuthFlowDeps {
  readonly apiOrigin: string | undefined;
  readonly fetch?: typeof fetch;
}

/** The only page outside this app that sign-in may send the browser to (ASVS V3.7.2). */
const PROVIDER_AUTHORIZE = new URL(WORKOS_AUTHORIZE_URL);

function redirect(to: string, request: Request, setCookies: readonly string[] = []): Response {
  const res = new Response(null, {
    status: 303,
    headers: { location: new URL(to, request.url).href, 'cache-control': 'no-store' },
  });
  for (const c of setCookies) res.headers.append('set-cookie', c);
  return res;
}

/** The visitor's signed address for one API call (T-802), so each visitor has their own bucket. */
const signed = (request: Request, method: string, path: string): Record<string, string> =>
  assertionHeader(
    {
      forwardedFor: request.headers.get('x-forwarded-for'),
      userAgent: request.headers.get('user-agent') ?? '',
    },
    method,
    path,
  );

const failed = (request: Request, reason: 'failed' | 'unavailable', cookies: string[] = []) =>
  redirect(`/sign-in?reason=${reason}`, request, cookies);

/**
 * Default deny: only the provider's authorize endpoint, or, on a loopback origin, this app's own
 * callback (the local fake provider).
 */
export function allowedTarget(target: URL, self: URL): boolean {
  if (target.username !== '' || target.password !== '') return false;
  if (target.origin === PROVIDER_AUTHORIZE.origin)
    return target.pathname === PROVIDER_AUTHORIZE.pathname;
  const loopback = self.hostname === 'localhost' || self.hostname === '127.0.0.1';
  return loopback && target.origin === self.origin && target.pathname === '/auth/callback';
}

/** `GET /auth/login`: asks the API for the authorization URL and keeps its state cookie. */
export async function startSignIn(request: Request, deps: AuthFlowDeps): Promise<Response> {
  if (deps.apiOrigin === undefined) return failed(request, 'unavailable');
  try {
    const res = await (deps.fetch ?? fetch)(new URL(employerAuthSignIn.path, deps.apiOrigin), {
      headers: {
        cookie: forwardedCookies(request.headers.get('cookie') ?? ''),
        ...signed(request, 'GET', employerAuthSignIn.path),
      },
      redirect: 'manual',
    });
    if (!res.ok) return failed(request, 'unavailable');
    const parsed = employerAuthSignIn.response.safeParse(await res.json());
    if (!parsed.success) return failed(request, 'unavailable');
    const target = new URL(parsed.data.authorizationUrl);
    if (!allowedTarget(target, new URL(request.url))) return failed(request, 'unavailable');
    const out = new Response(null, {
      status: 303,
      headers: { location: target.href, 'cache-control': 'no-store' },
    });
    for (const c of employerSetCookies(res.headers)) out.headers.append('set-cookie', c);
    return out;
  } catch {
    return failed(request, 'unavailable');
  }
}

/** `GET /auth/callback`: `code` and `state` go to the API with the state cookie. */
export async function completeSignIn(request: Request, deps: AuthFlowDeps): Promise<Response> {
  if (deps.apiOrigin === undefined) return failed(request, 'unavailable');
  const query = employerAuthCallback.query.safeParse(
    Object.fromEntries(new URL(request.url).searchParams),
  );
  if (!query.success) return failed(request, 'failed');
  try {
    const api = new URL(employerAuthCallback.path, deps.apiOrigin);
    api.searchParams.set('code', query.data.code);
    api.searchParams.set('state', query.data.state);
    const res = await (deps.fetch ?? fetch)(api, {
      headers: {
        cookie: forwardedCookies(request.headers.get('cookie') ?? ''),
        ...signed(request, 'GET', employerAuthCallback.path),
      },
      redirect: 'manual',
    });
    const cookies = employerSetCookies(res.headers);
    if (!res.ok) return failed(request, 'failed', cookies);
    const parsed = employerAuthCallback.response.safeParse(await res.json());
    return parsed.success ? redirect('/', request, cookies) : failed(request, 'failed', cookies);
  } catch {
    return failed(request, 'unavailable');
  }
}

/** `POST /auth/logout`: same origin only, so another site cannot sign an employer out. */
export async function signOut(request: Request, deps: AuthFlowDeps): Promise<Response> {
  if (!sameOrigin(request)) return new Response(null, { status: 403 });
  const header = request.headers.get('cookie') ?? '';
  const csrf = cookieValue(header, CSRF_COOKIE);
  const out = redirect('/sign-in', request);
  if (deps.apiOrigin === undefined || csrf === undefined) return out;
  const res = await (deps.fetch ?? fetch)(new URL(employerAuthSignOut.path, deps.apiOrigin), {
    method: 'POST',
    headers: {
      cookie: forwardedCookies(header),
      'x-csrf-token': decodeURIComponent(csrf),
      ...signed(request, 'POST', employerAuthSignOut.path),
    },
    redirect: 'manual',
  }).catch(() => null);
  for (const c of res === null ? [] : employerSetCookies(res.headers))
    out.headers.append('set-cookie', c);
  return out;
}
