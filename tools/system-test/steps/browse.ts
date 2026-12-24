/**
 * T-810 journey 2 helpers: a browser at a given address, as the load balancer would report it. The
 * web app reads the visitor from X-Forwarded-For (WEB_TRUST_PROXY_HOPS=1) and signs it for the API
 * (T-802); the API keys sign-in limits and lockout by that address.
 */
import { absorb, cookieHeader } from '../../dev/dev-stack.js';
import { WEB } from '../session.js';

export interface Visitor {
  readonly ip: string;
  readonly jar: Map<string, string>;
}

export const visitor = (ip: string): Visitor => ({ ip, jar: new Map() });

/** One request to the web app as this visitor; never follows a redirect. */
export async function webGet(v: Visitor, path: string): Promise<Response> {
  const res = await fetch(new URL(path, WEB), {
    headers: { cookie: cookieHeader(v.jar), 'x-forwarded-for': v.ip },
    redirect: 'manual',
  });
  absorb(v.jar, res);
  return res;
}

/** Where a response sends the browser: its own path for a 200, else the redirect's path. */
export function landing(res: Response): string {
  if (res.status === 200) return 'ok';
  const to = res.headers.get('location');
  return to === null
    ? `status ${String(res.status)}`
    : new URL(to, WEB).pathname + new URL(to, WEB).search;
}

/**
 * Starts sign-in at /auth/login: the provider's page when the API allowed it, `/login?reason=...`
 * when it refused (the web maps a 429 to `unavailable`, with no detail).
 */
export async function startSignIn(v: Visitor): Promise<string> {
  return landing(await webGet(v, '/auth/login'));
}

/** The whole sign-in, following the dev provider back through the web callback. */
export async function signInAt(v: Visitor): Promise<void> {
  let path = '/auth/login';
  for (let hop = 0; hop < 5; hop++) {
    const res = await webGet(v, path);
    const to = res.headers.get('location');
    if (res.status < 300 || res.status >= 400 || to === null) break;
    const next = new URL(to, WEB);
    if (next.origin !== new URL(WEB).origin)
      throw new Error(`sign-in left the web app: ${next.origin}`);
    path = next.pathname + next.search;
    if (next.pathname === '/' || next.pathname === '/login') break;
  }
  if (path.startsWith('/login')) throw new Error(`sign-in ended on ${path}`);
  if (!v.jar.has('__Host-ap_session')) throw new Error('sign-in set no session cookie');
}
