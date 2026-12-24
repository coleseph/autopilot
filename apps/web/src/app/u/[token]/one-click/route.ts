import { signerFor } from '../../../../lib/client-assertion.js';
import { renderTraceOf } from '../../../../lib/render-trace.js';
import { NextResponse, type NextRequest } from 'next/server';
import { kindFromQuery, sendUnsubscribe, TOKEN_PATTERN } from '../../../../lib/notify-api.js';

/**
 * RFC 8058 one-click unsubscribe: the mail provider POSTs `List-Unsubscribe=One-Click` to the
 * List-Unsubscribe URL. GET never acts (link prefetchers): it sends a person to the confirm page.
 */
export async function POST(
  request: NextRequest,
  context: { params: Promise<{ token: string }> },
): Promise<NextResponse> {
  const { token } = await context.params;
  const body = await request.text();
  if (
    !TOKEN_PATTERN.test(token) ||
    body.length > 256 ||
    !/(^|&)List-Unsubscribe=One-Click(&|$)/.test(body)
  )
    return new NextResponse(null, { status: 400 });
  const kind = kindFromQuery(request.nextUrl.searchParams.get('k'));
  const res = await sendUnsubscribe(
    process.env.API_INTERNAL_ORIGIN,
    token,
    kind,
    undefined,
    signerFor(request.headers),
    renderTraceOf(request.headers),
  );
  return new NextResponse(null, { status: res === 'ok' ? 200 : res === 'invalid' ? 400 : 503 });
}

export async function GET(
  request: NextRequest,
  context: { params: Promise<{ token: string }> },
): Promise<NextResponse> {
  const { token } = await context.params;
  const kind = kindFromQuery(request.nextUrl.searchParams.get('k'));
  const target = new URL(`/u/${TOKEN_PATTERN.test(token) ? token : 'invalid'}`, request.url);
  target.searchParams.set('k', kind);
  return NextResponse.redirect(target, 303);
}
