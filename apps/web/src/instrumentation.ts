import { e2eSessionAllowed } from './lib/session.js';

export async function register(): Promise<void> {
  if (process.env.AUTOPILOT_E2E_SESSION === '1' && !e2eSessionAllowed(process.env)) {
    // Fail loudly rather than silently ignoring the flag in a real environment.
    throw new Error('AUTOPILOT_E2E_SESSION is only allowed with AUTOPILOT_ENV=test or local');
  }
  // AUTOPILOT_E2E_BUILD is inlined at build time (next.config.ts), so in a normal build this
  // branch and the fixture modules it imports are removed from the bundle entirely.
  if (process.env.AUTOPILOT_E2E_BUILD === '1' && e2eSessionAllowed(process.env)) {
    const { registerE2eSources } = await import('./e2e-sources.js');
    registerE2eSources();
  }
}
