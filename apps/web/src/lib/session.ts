/**
 * Session access for the auth-guarded layout (T-110). The source is the API: the session cookies
 * (set by `/v1/auth/*`, T-103) are forwarded to `GET /v1/auth/me`. With no API origin configured,
 * or any error, there is no session, so the guard fails closed. Browser tests can register a
 * test source instead (see instrumentation.ts).
 */
import { cache } from 'react';
import { redirect } from 'next/navigation';
import { fetchSession, type Session } from './api-session.js';
export { SessionUnavailableError } from './api-session.js';
import { serverDeps } from './server-api.js';

export type { Session };
export type SessionSource = () => Promise<Session | null>;

const KEY = Symbol.for('autopilot.web.sessionSource');
type Holder = { [KEY]?: SessionSource };

/** Stored on globalThis because instrumentation and route bundles do not share module state. */
export function registerSessionSource(source: SessionSource): void {
  (globalThis as Holder)[KEY] = source;
}

/**
 * Memoised per request (React `cache`): layout, page and actions share one lookup. Fail closed: null
 * is "no session". A rate limit or an outage throws SessionUnavailableError instead (T-801), which
 * the app's error boundary shows as a retry state; it is never turned into a sign-out.
 */
export const getSession = cache(async (): Promise<Session | null> => {
  const source = (globalThis as Holder)[KEY];
  if (source) return source();
  const { apiOrigin, cookieHeader, sign } = await serverDeps();
  return fetchSession({ apiOrigin, cookieHeader, ...(sign ? { sign } : {}) });
});

/** Redirects to /login when there is no session. Use in every authenticated layout and action. */
export async function requireSession(): Promise<Session> {
  const session = await getSession();
  if (!session) redirect('/login');
  // Until the user confirms or declines the account link, every screen but sign-in stays locked.
  if (session.linkPending) redirect('/login?reason=link_pending');
  return session;
}

/**
 * Test sessions for browser tests only. Needs both the opt-in flag and an explicit non-prod
 * environment name; an unset or unknown AUTOPILOT_ENV never enables it.
 */
export function e2eSessionAllowed(env: Readonly<Record<string, string | undefined>>): boolean {
  return (
    env.AUTOPILOT_E2E_SESSION === '1' &&
    (env.AUTOPILOT_ENV === 'test' || env.AUTOPILOT_ENV === 'local')
  );
}
