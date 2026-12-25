/**
 * Calls for Settings > Security (T-723), moved from apps/web/src/lib/security-api.ts (T-931).
 * Sessions, paired devices and the step-up state, all through the typed routes. Ownership and
 * step-up are decided by the API, never here; a step-up grant rides in the caller's `Call`.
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
import type { Call } from '../call.js';
import type { Outcome } from '../outcome.js';

export interface SecurityPageData {
  readonly sessions: readonly SessionSummary[];
  readonly devices: readonly DeviceSummary[];
  /** The visitor passed a step-up check recently, so sensitive actions go through. */
  readonly stepUpFresh: boolean;
}

export function loadSecurity(call: Call): Promise<Outcome<SecurityPageData>> {
  return call(async (opts) => {
    const [sessions, devices, me] = await Promise.all([
      callRoute(authSessionsList, undefined, opts),
      callRoute(authDevicesList, undefined, opts),
      callRoute(authMe, undefined, opts),
    ]);
    return { sessions: sessions.items, devices: devices.items, stepUpFresh: me.stepUpFresh };
  });
}

export function revokeSession(call: Call, sessionId: string): Promise<Outcome<true>> {
  return call(async (opts) => {
    await callRoute(authSessionsRevoke, { params: { sessionId } }, opts);
    return true as const;
  });
}

/** Signs out every other session; the API requires a fresh step-up. */
export function revokeOtherSessions(call: Call): Promise<Outcome<number>> {
  return call(async (opts) => (await callRoute(authSessionsRevokeOthers, undefined, opts)).revoked);
}

/** Removes a paired device. A phone may remove itself; any other needs a step-up grant. */
export function revokeDevice(call: Call, pairingId: string): Promise<Outcome<true>> {
  return call(async (opts) => {
    await callRoute(authDevicesRevoke, { params: { pairingId } }, opts);
    return true as const;
  });
}
