/**
 * The device list's revoke (T-901 part 3): one route for every paired device, extension or phone.
 * Each is denied and audited as its own kind (`auth.extension.revoked` or `auth.mobile.revoked`).
 */
import { EXTENSION_KIND } from './extension-tokens.js';
import { MOBILE_KIND } from './mobile-tokens.js';
import { revokePairedDevice } from './pairing-tokens.js';
import type { AuthServices } from './services.js';

const DEVICE_KINDS = [EXTENSION_KIND, MOBILE_KIND] as const;

/** Revokes one device: the store row, then the deny set so access tokens stop at once. */
export const revokeDevice = (s: AuthServices, userId: string, pairingId: string, traceId: string) =>
  revokePairedDevice(s, DEVICE_KINDS, userId, pairingId, traceId);
