/**
 * T-510 CO-25: every use of `AUTH_COUNTER_KEY` gets its own HKDF-SHA256 subkey, so a key leaked from
 * one use (say a lockout counter key in KV) says nothing about the others. The raw key is read only
 * here and in config/compose; `subkeys.test.ts` fails if any other file under apps/api/src reads it.
 */
import { deriveInviteKey, INVITE_KEY_INFO } from '@autopilot/db';
import { hkdfSync } from 'node:crypto';

export const SUBKEY_INFO = {
  /** `known_devices.device_hash` (T-510 CO-21, docs/design/T-510-new-device.md D1). */
  device: 'autopilot/device/v1',
  /** Lockout counter keys in the shared KV (T-103 section 7). */
  lockout: 'autopilot/lockout/v1',
  /** `audit_events.ip_hash` (T-103 section 8). */
  auditIp: 'autopilot/audit-ip/v1',
  /** `invites.code_hash` (T-991). */
  invite: INVITE_KEY_INFO,
} as const;

export interface CounterSubkeys {
  readonly device: Buffer;
  readonly lockout: Buffer;
  readonly auditIp: Buffer;
  readonly invite: Buffer;
}

/** `HKDF-SHA256(AUTH_COUNTER_KEY, salt = empty, info = label)`, 32 bytes each. */
export function deriveSubkey(counterKey: string, info: string): Buffer {
  return Buffer.from(hkdfSync('sha256', counterKey, Buffer.alloc(0), info, 32));
}

/**
 * The subkeys that are part of the auth module's secrets, under their names there. Sign-up codes
 * have their own secret (T-991), which the admin console has too; unset, a subkey stands in.
 */
export const authSecretKeys = (k: CounterSubkeys, inviteSecret?: string) => ({
  lockoutKey: k.lockout,
  deviceKey: k.device,
  inviteKey: inviteSecret === undefined ? k.invite : deriveInviteKey(inviteSecret),
});

export function deriveCounterSubkeys(counterKey: string): CounterSubkeys {
  return {
    device: deriveSubkey(counterKey, SUBKEY_INFO.device),
    lockout: deriveSubkey(counterKey, SUBKEY_INFO.lockout),
    auditIp: deriveSubkey(counterKey, SUBKEY_INFO.auditIp),
    invite: deriveSubkey(counterKey, SUBKEY_INFO.invite),
  };
}
