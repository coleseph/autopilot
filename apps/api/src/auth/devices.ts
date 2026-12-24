/**
 * The device cookie behind the new-device sign-in notice (T-510 CO-21, docs/design/T-510-new-device.md
 * D1). The browser holds a random 128-bit id; the database holds only
 * `HMAC-SHA256(K_device, user_id ‖ device_id)`, so a leaked row cannot be replayed as a cookie.
 * `K_device` is an HKDF subkey of `AUTH_COUNTER_KEY` with its own label, never the raw key
 * (CO-25 moves the audit sink and the lockout counter to their own labels too).
 */
import { createHmac, hkdfSync, randomBytes } from 'node:crypto';
import type { DeviceBrowser, DeviceOs } from '@autopilot/contracts';
import { COOKIE, type SetCookie } from './cookies.js';

export const DEVICE_KEY_INFO = 'autopilot/device/v1';
/** 400 days, the browser cap on cookie lifetime. */
export const DEVICE_COOKIE_MAX_AGE_S = 400 * 24 * 60 * 60;
/** 16 random bytes, base64url without padding. Anything else is treated as no cookie. */
const DEVICE_ID = /^[A-Za-z0-9_-]{22}$/;

/** `K_device = HKDF-SHA256(AUTH_COUNTER_KEY, salt = empty, info = "autopilot/device/v1")`. */
export function deviceKey(counterKey: string): Buffer {
  return Buffer.from(hkdfSync('sha256', counterKey, Buffer.alloc(0), DEVICE_KEY_INFO, 32));
}

/** A well-formed id from the request's cookie, or null (missing or malformed counts as new). */
export function presentedDeviceId(raw: string | undefined): string | null {
  return raw !== undefined && DEVICE_ID.test(raw) ? raw : null;
}

export function newDeviceId(): string {
  return randomBytes(16).toString('base64url');
}

/** 32 bytes. The user id is bound in, so one browser's id never matches another user's row. */
export function deviceHash(key: Uint8Array, userId: string, deviceId: string): Uint8Array {
  return createHmac('sha256', key).update(`${userId}\u0000${deviceId}`).digest();
}

export function deviceCookie(deviceId: string): SetCookie {
  return {
    name: COOKIE.device,
    value: deviceId,
    options: { maxAgeSeconds: DEVICE_COOKIE_MAX_AGE_S },
  };
}

/** Coarse browser family from a user agent. The raw string is never stored or sent. */
export function deviceBrowser(userAgent: string): DeviceBrowser {
  if (/Edg\//.test(userAgent)) return 'edge';
  if (/Firefox\//.test(userAgent)) return 'firefox';
  if (/Chrome\//.test(userAgent)) return 'chrome';
  if (/Safari\//.test(userAgent)) return 'safari';
  return 'other';
}

export function deviceOs(userAgent: string): DeviceOs {
  if (/Windows/.test(userAgent)) return 'windows';
  if (/Android/.test(userAgent)) return 'android';
  if (/iPhone|iPad/.test(userAgent)) return 'ios';
  if (/Mac OS X/.test(userAgent)) return 'macos';
  if (/Linux/.test(userAgent)) return 'linux';
  return 'other';
}

export type SignInDeviceKind = 'known' | 'sign_up' | 'notify' | 'held';

/**
 * Records a sign-in's device and, in the same user transaction, queues its notice (D3, D6). If the
 * outbox write fails the sign-in fails, so a notice can never be skipped.
 */
export interface DeviceStore {
  recordSignIn(input: {
    readonly userId: string;
    readonly deviceHash: Uint8Array;
    readonly signUp: boolean;
    readonly browser: DeviceBrowser;
    readonly os: DeviceOs;
    readonly now: Date;
  }): Promise<SignInDeviceKind>;
}
