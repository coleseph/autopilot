import { clientAssertionBootProblem } from './lib/client-assertion-keys.js';
import { exportHostBootProblem } from './lib/privacy-view.js';
import { e2eSessionAllowed } from './lib/e2e-session.js';
import type { RequestErrorContext, RequestErrorRequest } from './lib/request-error.js';
import { mobileRedirectBootProblem } from './lib/mobile-redirects.js';

export async function register(): Promise<void> {
  if (process.env.AUTOPILOT_E2E_SESSION === '1' && !e2eSessionAllowed(process.env)) {
    // Fail loudly rather than silently ignoring the flag in a real environment.
    throw new Error('AUTOPILOT_E2E_SESSION is only allowed with AUTOPILOT_ENV=test or local');
  }
  // A deployed web process without its pinned export host would refuse every download, so refuse
  // to start instead of failing later (ASVS V3.7.2).
  const exportHost = exportHostBootProblem(process.env);
  if (exportHost !== null) throw new Error(exportHost);
  // Without its signing key every visitor would share one rate and lockout bucket at the API (T-802).
  const assertion = clientAssertionBootProblem(process.env);
  if (assertion !== null) throw new Error(assertion);
  // T-817: the shared logger, the console redirect and the request metrics. Node only: the logger
  // writes to the process's stdout and the edge runtime has none.
  if (process.env.NEXT_RUNTIME === 'nodejs') {
    const { startWebObservability } = await import('./lib/web-observability.js');
    startWebObservability(process.env);
  }
  // The phone hand-off's return links: prod decides them explicitly, and a typo refuses to boot (T-902).
  const mobile = mobileRedirectBootProblem(process.env);
  if (mobile !== null) throw new Error(mobile);
  // AUTOPILOT_E2E_BUILD is inlined at build time (next.config.ts), so in a normal build this
  // branch and the fixture modules it imports are removed from the bundle entirely.
  // Node only: the fixture sources reach server code that signs with the Node crypto module (not in the edge build).
  if (
    process.env.NEXT_RUNTIME === 'nodejs' &&
    process.env.AUTOPILOT_E2E_BUILD === '1' &&
    e2eSessionAllowed(process.env)
  ) {
    const { registerE2eSources } = await import('./e2e-sources.js');
    registerE2eSources();
  }
}

/**
 * Next calls this for every error a request throws, whatever Next then shows. The line carries the
 * digest on the error page, so a person's reference finds it (T-817).
 */
export async function onRequestError(
  err: unknown,
  request: RequestErrorRequest,
  context: RequestErrorContext,
): Promise<void> {
  if (process.env.NEXT_RUNTIME !== 'nodejs') return;
  const { logRequestError } = await import('./lib/web-observability.js');
  logRequestError(err, request, context);
}
