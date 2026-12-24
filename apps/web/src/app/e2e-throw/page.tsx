import { notFound } from 'next/navigation';
import { fetchSession } from '../../lib/api-session.js';
import { serverDeps } from '../../lib/server-api.js';

export const dynamic = 'force-dynamic';

/**
 * A page that throws, for the production-build observability test (T-817). Only a test build
 * (AUTOPILOT_E2E_BUILD=1, inlined at build time) keeps the throw; every other build answers 404.
 * The error message holds a planted secret so the test can prove it never reaches a log line.
 */
export default async function ThrowPage(): Promise<never> {
  if (process.env.AUTOPILOT_E2E_BUILD !== '1') notFound();
  // One API call first, so the test can see the trace id it carries (T-817).
  const { apiOrigin, cookieHeader, sign } = await serverDeps();
  await fetchSession({ apiOrigin, cookieHeader, ...(sign ? { sign } : {}) });
  // Built at run time so no key-shaped literal sits in the source for secret scanners.
  const planted = ['sk-ant', 'api03', 'PLANTEDSECRETPLANTEDSECRETPLANTED'].join('-');
  throw new Error(`planted failure ${planted} jane.doe@example.com`);
}
