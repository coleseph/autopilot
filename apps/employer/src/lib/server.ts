/**
 * The one place server code turns the incoming request into employer API call settings. Pages and
 * actions call `employer(contract, input)`; nothing else reads the request's cookies.
 */
import type { ResponseOf, RouteContract } from '@autopilot/contracts/employer';
import { cookies } from 'next/headers';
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
  return call(contract, input, { origin: employerApiOrigin(), cookieHeader });
}
