import { NextResponse, type NextRequest } from 'next/server';
import {
  GMAIL_FLOW_COOKIE,
  isFlowCookieValue,
  isPhoneState,
} from '../../../../lib/gmail-flow-cookie.js';
import { completeConnect, stashPhoneCallback } from '../../../../lib/inbox-api.js';
import { requireSession } from '../../../../lib/session.js';
import { serverDeps } from '../../../../lib/server-api.js';

/**
 * Google sends the visitor back here after consent (GMAIL_REDIRECT_URI). The code and state are
 * handed straight to the API, which checks the state against the one it issued; nothing is stored
 * here and the redirect that follows carries neither value.
 */
export async function GET(req: NextRequest): Promise<NextResponse> {
  const q = req.nextUrl.searchParams;
  // A phone's flow has no web session in this browser: the flow cookie it set at /m/gmail-start is
  // what binds this callback to that flow (T-926 D2). The code goes to the API and nowhere else.
  if (isPhoneState(q.get('state'))) return phoneCallback(req);
  await requireSession();
  const code = q.get('code');
  const state = q.get('state');
  // A relative Location keeps the visitor on the host they came in on, whatever the proxy says.
  const to = (qs: string) =>
    new NextResponse(null, {
      status: 303,
      headers: {
        location: `/inbox?${qs}`,
        // The request URL carried an auth code: keep the response out of caches. The shell's
        // global Referrer-Policy (strict-origin-when-cross-origin) already sends no path or query.
        'cache-control': 'no-store',
      },
    });
  if (q.get('error') !== null) return to('notice=declined');
  if (code === null || state === null) return to('error=invalid');
  const res = await completeConnect(await serverDeps(), code, state);
  return res.ok ? to('notice=connected') : to(`error=${res.reason}`);
}

/** Hands Google's answer to the API with the flow cookie, clears the cookie and returns to the app link. */
async function phoneCallback(req: NextRequest): Promise<NextResponse> {
  const q = req.nextUrl.searchParams;
  const state = q.get('state') ?? '';
  const code = q.get('code');
  const cookie = req.cookies.get(GMAIL_FLOW_COOKIE)?.value;
  const declined = q.get('error') !== null;
  const answered = declined || code !== null;
  const res =
    isFlowCookieValue(cookie) && answered
      ? await stashPhoneCallback(await serverDeps(), {
          state,
          ...(declined ? { declined: true } : { code: code ?? '' }),
          flowCookie: cookie,
        })
      : null;
  const out = new NextResponse(null, {
    status: 303,
    headers: {
      location:
        res?.ok === true
          ? `/m/gmail-return?r=${encodeURIComponent(res.value.returnNonce)}`
          : '/m/gmail-refused',
      'cache-control': 'no-store',
    },
  });
  out.cookies.set(GMAIL_FLOW_COOKIE, '', { path: '/', secure: true, httpOnly: true, maxAge: 0 });
  return out;
}
