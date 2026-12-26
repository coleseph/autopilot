/**
 * The one place server code turns the incoming request into employer API call settings. Pages and
 * actions call `employer(contract, input)`; nothing else reads the request's cookies.
 */
import type { ResponseOf, RouteContract } from '@autopilot/contracts/employer';
import { cookies, headers } from 'next/headers';
import { call, employerApiOrigin, type CallInput, type CallResult } from './api.js';

export async function employer<C extends RouteContract>(
  contract: C,
  input: CallInput = {},
): Promise<CallResult<ResponseOf<C>>> {
  const jar = await cookies();
  const cookieHeader = jar
    .getAll()
    .map((c) => `${c.name}=${encodeURIComponent(c.value)}`)
    .join('; ');
  const incoming = await headers();
  const visitor = {
    forwardedFor: incoming.get('x-forwarded-for'),
    userAgent: incoming.get('user-agent') ?? '',
  };
  return call(contract, input, { origin: employerApiOrigin(), cookieHeader, visitor });
}
