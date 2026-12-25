import { NextResponse, type NextRequest } from 'next/server';
import { GMAIL_FLOW_COOKIE, GMAIL_FLOW_MAX_AGE_S } from '../../../lib/gmail-flow-cookie.js';
import { beginPhoneFlow } from '../../../lib/inbox-api.js';
import { serverDeps } from '../../../lib/server-api.js';

export const dynamic = 'force-dynamic';

const GOOGLE_AUTH_PREFIX = 'https://accounts.google.com/';

/**
 * The app opens this in the system browser (T-926 D1). The ticket in the link is single use: the API
 * trades it for Google's consent URL and a flow cookie, which this browser keeps so that only it can
 * hand Google's answer back. No session is needed or read. Anything wrong shows one page that names
 * no reason.
 */
export async function GET(req: NextRequest): Promise<NextResponse> {
  const ticket = req.nextUrl.searchParams.get('t') ?? '';
  const res = /^[A-Za-z0-9_-]{32}$/.test(ticket)
    ? await beginPhoneFlow(await serverDeps(), ticket)
    : null;
  // Defence in depth: whatever the API says, this page only ever sends the browser to Google.
  if (res === null || !res.ok || !res.value.googleUrl.startsWith(GOOGLE_AUTH_PREFIX)) {
    return new NextResponse(null, {
      status: 303,
      headers: { location: '/m/gmail-refused', 'cache-control': 'no-store' },
    });
  }
  const out = new NextResponse(null, {
    status: 303,
    headers: { location: res.value.googleUrl, 'cache-control': 'no-store' },
  });
  out.cookies.set(GMAIL_FLOW_COOKIE, res.value.flowCookie, {
    path: '/',
    httpOnly: true,
    secure: true,
    sameSite: 'lax',
    maxAge: GMAIL_FLOW_MAX_AGE_S,
  });
  return out;
}
