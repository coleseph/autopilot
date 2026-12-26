/**
 * Request proxy: the nonce CSP and the security headers on every page response (T-965 D1). The
 * nonce rides on the request so Next stamps it on its own scripts and styles. Every page is
 * `no-store`: they show people and invitation state.
 */
import { NextResponse, type NextRequest } from 'next/server';
import { buildCsp, newNonce, securityHeaders } from './lib/csp.js';

export function proxy(request: NextRequest): NextResponse {
  const nonce = newNonce();
  const csp = buildCsp({ nonce, dev: process.env.NODE_ENV !== 'production' });
  const headers = new Headers(request.headers);
  headers.set('x-nonce', nonce);
  headers.set('content-security-policy', csp);
  const response = NextResponse.next({ request: { headers } });
  response.headers.set('content-security-policy', csp);
  response.headers.set('cache-control', 'no-store');
  for (const [k, v] of Object.entries(securityHeaders())) response.headers.set(k, v);
  return response;
}

export const config = {
  matcher: [{ source: '/((?!_next/static|_next/image|favicon.ico).*)' }],
};
