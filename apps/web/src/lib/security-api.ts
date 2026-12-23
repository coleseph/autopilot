/**
 * Server-side calls for Settings > Security (T-723). Sessions, paired devices and the step-up
 * state, all through the typed routes with the visitor's own cookies; ownership and step-up are
 * decided by the API, never here.
 */
import {
  authDevicesList,
  authDevicesRevoke,
  authMe,
  authSessionsList,
  authSessionsRevoke,
  authSessionsRevokeOthers,
  callRoute,
  type DeviceSummary,
  type SessionSummary,
} from '@autopilot/contracts';
import { call, type Outcome, type SupportApiDeps } from './support-api.js';

export interface SecurityPageData {
  readonly sessions: readonly SessionSummary[];
  readonly devices: readonly DeviceSummary[];
  /** The visitor passed a step-up check recently, so sensitive actions go through. */
  readonly stepUpFresh: boolean;
}

export function loadSecurity(deps: SupportApiDeps): Promise<Outcome<SecurityPageData>> {
  return call(deps, async (opts) => {
    const [sessions, devices, me] = await Promise.all([
      callRoute(authSessionsList, undefined, opts),
      callRoute(authDevicesList, undefined, opts),
      callRoute(authMe, undefined, opts),
    ]);
    return { sessions: sessions.items, devices: devices.items, stepUpFresh: me.stepUpFresh };
  });
}

export function revokeSession(deps: SupportApiDeps, sessionId: string): Promise<Outcome<true>> {
  return call(deps, async (opts) => {
    await callRoute(authSessionsRevoke, { params: { sessionId } }, opts);
    return true as const;
  });
}

/** Signs out every other session; the API requires a fresh step-up. */
export function revokeOtherSessions(
  deps: SupportApiDeps,
  stepUpCookie = '',
): Promise<Outcome<number>> {
  return call(
    deps,
    async (opts) => (await callRoute(authSessionsRevokeOthers, undefined, opts)).revoked,
    stepUpCookie,
  );
}

export function revokeDevice(deps: SupportApiDeps, pairingId: string): Promise<Outcome<true>> {
  return call(deps, async (opts) => {
    await callRoute(authDevicesRevoke, { params: { pairingId } }, opts);
    return true as const;
  });
}
