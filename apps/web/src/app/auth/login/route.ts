/** Starts sign-in: asks the API for the WorkOS authorization URL and sends the browser there. */
import { authSignIn, callRoute } from '@autopilot/contracts';
import { NextResponse } from 'next/server';
import { apiOrigin } from '../../../lib/api-origin.js';

export async function GET(request: Request): Promise<NextResponse> {
  const origin = apiOrigin();
  const back = (reason: string) =>
    NextResponse.redirect(new URL(`/login?reason=${reason}`, request.url));
  if (origin === undefined) return back('unavailable');
  try {
    const { authorizationUrl } = await callRoute(authSignIn, undefined, {
      baseUrl: origin,
      validateResponses: true,
    });
    const target = new URL(authorizationUrl);
    if (target.protocol !== 'https:' || target.username !== '') return back('unavailable');
    return NextResponse.redirect(target);
  } catch {
    return back('unavailable');
  }
}
