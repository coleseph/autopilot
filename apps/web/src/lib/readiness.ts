/**
 * Readiness of the web service (T-702 section 3.2): ready when the API answers /readyz within two
 * seconds over the internal origin. `/healthz` (liveness) never calls anything.
 */
import { apiOrigin } from './api-origin.js';

export const READY_TIMEOUT_MS = 2000;

export async function webReadiness(
  env: Readonly<Record<string, string | undefined>> = process.env,
  fetchImpl: typeof fetch = fetch,
): Promise<{ ok: boolean }> {
  const origin = apiOrigin(env);
  if (origin === undefined) return { ok: false };
  try {
    const res = await fetchImpl(`${origin}/readyz`, {
      signal: AbortSignal.timeout(READY_TIMEOUT_MS),
      redirect: 'error',
      cache: 'no-store',
    });
    return { ok: res.status === 200 };
  } catch {
    return { ok: false };
  }
}
