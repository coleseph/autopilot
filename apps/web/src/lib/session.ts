/**
 * Session access for the auth-guarded layout (T-110). The real source (WorkOS AuthKit session
 * cookie, T-103) registers itself at startup. Until one is registered every request is
 * unauthenticated, so the guard fails closed.
 */
import { redirect } from 'next/navigation';

export interface Session {
  readonly userId: string;
  readonly displayName: string;
}
export type SessionSource = () => Promise<Session | null>;

const KEY = Symbol.for('autopilot.web.sessionSource');
type Holder = { [KEY]?: SessionSource };

/** Stored on globalThis because instrumentation and route bundles do not share module state. */
export function registerSessionSource(source: SessionSource): void {
  (globalThis as Holder)[KEY] = source;
}

export async function getSession(): Promise<Session | null> {
  const source = (globalThis as Holder)[KEY];
  return source ? source() : null;
}

/** Redirects to /login when there is no session. Use in every authenticated layout and action. */
export async function requireSession(): Promise<Session> {
  const session = await getSession();
  if (!session) redirect('/login');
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
