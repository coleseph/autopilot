/**
 * The employer web's client-assertion key format and its boot check, with no crypto, so
 * instrumentation can import it in every runtime (as apps/web's client-assertion-keys.ts).
 */
export const ASSERTION_KEYS_FORMAT =
  /^\d{1,4}:[A-Za-z0-9+/]{43}=?(,\d{1,4}:[A-Za-z0-9+/]{43}=?)*$/u;

/**
 * A deployed process refuses to start without a usable key: without one every visitor would share
 * the web task's address in the employer API's sign-in buckets.
 */
export function assertionBootProblem(
  env: Readonly<Record<string, string | undefined>>,
): string | null {
  if (env.EMPLOYER_DEPLOYED !== '1') return null;
  return ASSERTION_KEYS_FORMAT.test(env.EMPLOYER_CLIENT_ASSERTION_KEYS ?? '')
    ? null
    : 'EMPLOYER_CLIENT_ASSERTION_KEYS is required and must parse when EMPLOYER_DEPLOYED=1';
}
