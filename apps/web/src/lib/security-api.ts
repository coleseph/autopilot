/**
 * Server-side calls for Settings > Security (T-723). The calls live in `@autopilot/app-client/security`
 * (T-931); here they run with the visitor's own cookies. Ownership and step-up are decided by the
 * API, never here.
 */
import * as api from '@autopilot/app-client/security';
import { call, type Outcome, type SupportApiDeps } from './support-api.js';

export type { SecurityPageData } from '@autopilot/app-client/security';

export function loadSecurity(deps: SupportApiDeps): Promise<Outcome<api.SecurityPageData>> {
  return api.loadSecurity((fn) => call(deps, fn));
}

export function revokeSession(deps: SupportApiDeps, sessionId: string): Promise<Outcome<true>> {
  return api.revokeSession((fn) => call(deps, fn), sessionId);
}

/** Signs out every other session; the API requires a fresh step-up. */
export function revokeOtherSessions(
  deps: SupportApiDeps,
  stepUpCookie = '',
): Promise<Outcome<number>> {
  return api.revokeOtherSessions((fn) => call(deps, fn, stepUpCookie));
}

export function revokeDevice(deps: SupportApiDeps, pairingId: string): Promise<Outcome<true>> {
  return api.revokeDevice((fn) => call(deps, fn), pairingId);
}
