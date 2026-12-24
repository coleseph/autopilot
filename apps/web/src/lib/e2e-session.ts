/** Kept apart from session.ts so instrumentation (which also compiles for the edge) imports no server-only code. */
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
