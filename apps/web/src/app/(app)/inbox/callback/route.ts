import { NextResponse, type NextRequest } from 'next/server';
import { completeConnect } from '../../../../lib/inbox-api.js';
import { requireSession } from '../../../../lib/session.js';
import { serverDeps } from '../../../../lib/server-api.js';

/**
 * Google sends the visitor back here after consent (GMAIL_REDIRECT_URI). The code and state are
 * handed straight to the API, which checks the state against the one it issued; nothing is stored
 * here and the redirect that follows carries neither value.
 */
export async function GET(req: NextRequest): Promise<NextResponse> {
  await requireSession();
  const q = req.nextUrl.searchParams;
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
