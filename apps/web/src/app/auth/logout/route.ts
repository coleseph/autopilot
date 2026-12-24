/**
 * Ends the session through the API. The API clears its cookies; they are passed straight through.
 * Sign-out is POST-only and same-origin only, so another site cannot sign a user out.
 */
import { NextResponse } from 'next/server';
import { apiOrigin, sameOrigin } from '../../../lib/api-origin.js';
import { forwardedCookies } from '../../../lib/api-session.js';
import { signerFor } from '../../../lib/client-assertion.js';

const CSRF_COOKIE = '__Host-ap_csrf';

function cookieValue(header: string, name: string): string | undefined {
  for (const part of header.split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === name) return part.slice(i + 1).trim();
  }
  return undefined;
}

export async function POST(request: Request): Promise<NextResponse> {
  if (!sameOrigin(request)) return new NextResponse(null, { status: 403 });
  const origin = apiOrigin();
  const cookieHeader = request.headers.get('cookie') ?? '';
  const csrf = cookieValue(cookieHeader, CSRF_COOKIE);
  if (origin === undefined || csrf === undefined) return new NextResponse(null, { status: 204 });
  const res = await fetch(`${origin}/v1/auth/sign-out`, {
    method: 'POST',
    headers: {
      cookie: forwardedCookies(cookieHeader),
      'x-csrf-token': decodeURIComponent(csrf),
      ...signerFor(request.headers)('POST', '/v1/auth/sign-out'),
    },
  }).catch(() => null);
  const out = new NextResponse(null, { status: 204 });
  for (const setCookie of res?.headers.getSetCookie() ?? [])
    out.headers.append('set-cookie', setCookie);
  return out;
}
