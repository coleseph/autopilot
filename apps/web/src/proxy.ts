/**
 * Request proxy (Next 16 "proxy", formerly middleware): sets the nonce CSP and the security
 * headers on every page response. The nonce rides on the request so Next stamps it on its own
 * scripts and styles.
 */
import { NextResponse, type NextRequest } from 'next/server';
import { buildCsp, newNonce, securityHeaders } from './lib/csp.js';
import { countRequest } from './lib/request-count.js';
import { newTraceparent } from './lib/trace.js';

const HANDOFF_PAGES = /^\/m(\/|$)/;
/** The cookie of a signed-in browser. Its value is the API's to check; here only its presence counts. */
const SESSION_COOKIE = '__Host-ap_session';

const NO_STORE_PAGES = /^\/(applications\/[^/]+\/copy|answers\/self-id)(\/|$)/;

export function proxy(request: NextRequest): NextResponse {
  // T-817: the denominator of the web error rate.
  countRequest();
  const nonce = newNonce();
  const csp = buildCsp({
    nonce,
    dev: process.env.NODE_ENV !== 'production',
    apiOrigin: process.env.NEXT_PUBLIC_API_ORIGIN,
  });
  const headers = new Headers(request.headers);
  headers.set('x-nonce', nonce);
  // T-817: one trace id for this request, whatever the browser sent. Server-side API calls carry it.
  headers.set('traceparent', newTraceparent());
  headers.set('content-security-policy', csp);
  // T-867: `/` for a visitor with no session is the landing page chat. The page sends the visitor to
  // sign-in, as before, while the switch `start_chat` is off.
  const visitor = request.nextUrl.pathname === '/' && !request.cookies.has(SESSION_COOKIE);
  const response = visitor
    ? NextResponse.rewrite(new URL('/start', request.url), { request: { headers } })
    : NextResponse.next({ request: { headers } });
  response.headers.set('content-security-policy', csp);
  for (const [k, v] of Object.entries(securityHeaders())) response.headers.set(k, v);
  // Pages that can show answers (T-732): never stored by the browser or an intermediary, and not
  // restored from the back/forward cache.
  if (NO_STORE_PAGES.test(request.nextUrl.pathname))
    response.headers.set('cache-control', 'no-store');
  // The phone hand-off pages (T-902): never stored, and no Referer leaves them for any link.
  if (HANDOFF_PAGES.test(request.nextUrl.pathname)) {
    response.headers.set('cache-control', 'no-store');
    response.headers.set('referrer-policy', 'no-referrer');
  }
  return response;
}

export const config = {
  matcher: [{ source: '/((?!_next/static|_next/image|favicon.ico).*)' }],
};
