/**
 * K_notify derivations (T-717 sections 5 and 6). Every value is an HMAC-SHA-256 with a domain
 * label, so one key never yields the same bytes for two purposes:
 *   - address hash: the suppression key for a normalised address (one per retained key version);
 *   - unsubscribe token: derived from the user id and the token generation, never stored;
 *   - token hash: what the database keeps, so a leaked table cannot be replayed as a link;
 *   - message id hash: the SES message id a suppression came from.
 * The raw address and the raw token never leave these functions' callers.
 */
import { createHmac } from 'node:crypto';
import { keyedHash, normalizeNotifyAddress, unsubscribeTokenHash, type Hmac } from '@autopilot/db';

export interface NotifyKey {
  readonly version: number;
  readonly key: Uint8Array;
}

/** The highest version is current; the rest are kept so a rotation never un-suppresses anyone. */
export function currentKey(keys: readonly NotifyKey[]): NotifyKey {
  const sorted = [...keys].sort((a, b) => b.version - a.version);
  const top = sorted[0];
  if (top === undefined) throw new Error('no notify key configured');
  return top;
}

/** The address hash under each retained key version, current first (at most eight). */
export function addressHashes(
  keys: readonly NotifyKey[],
  address: string,
): { readonly hash: Hmac; readonly version: number }[] {
  const normalised = normalizeNotifyAddress(address);
  return [...keys]
    .sort((a, b) => b.version - a.version)
    .slice(0, 8)
    .map((k) => ({
      hash: keyedHash(k.key, `notify-address:v1:${normalised}`),
      version: k.version,
    }));
}

export function messageIdHash(key: NotifyKey, messageId: string): Hmac {
  return keyedHash(key.key, `notify-message:v1:${messageId}`);
}

/** 43 characters of base64url, opaque: no uuid or email shape. */
export function unsubscribeToken(key: NotifyKey, userId: string, generation: number): string {
  return createHmac('sha256', key.key)
    .update(`notify-unsub-token:v1:${userId}:${String(generation)}`)
    .digest('base64url');
}

export const TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;

export function tokenHash(key: NotifyKey, token: string): Hmac {
  return unsubscribeTokenHash(key.key, token);
}
