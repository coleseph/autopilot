/**
 * Sealed cookie values (AES-256-GCM). The key is derived from SESSION_SECRET with HKDF and a purpose
 * label, so the session and the OAuth state cookies cannot be swapped for one another.
 */
import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'node:crypto';

/** The full 16-byte GCM tag is required; a shorter one is never accepted. */
const TAG_BYTES = 16;

export function sealKey(secret: string, purpose: string): Buffer {
  return Buffer.from(
    hkdfSync(
      'sha256',
      Buffer.from(secret, 'base64'),
      Buffer.alloc(0),
      `autopilot-admin:${purpose}`,
      32,
    ),
  );
}

export function seal(key: Buffer, value: unknown): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv, { authTagLength: TAG_BYTES });
  const body = Buffer.concat([cipher.update(JSON.stringify(value), 'utf8'), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), body]).toString('base64url');
}

/** Returns the value, or null for anything that was not sealed with this key. */
export function unseal(key: Buffer, token: string): unknown {
  try {
    const raw = Buffer.from(token, 'base64url');
    if (raw.length < 29) return null;
    const decipher = createDecipheriv('aes-256-gcm', key, raw.subarray(0, 12), {
      authTagLength: TAG_BYTES,
    });
    decipher.setAuthTag(raw.subarray(12, 12 + TAG_BYTES));
    const text = Buffer.concat([
      decipher.update(raw.subarray(12 + TAG_BYTES)),
      decipher.final(),
    ]).toString('utf8');
    return JSON.parse(text) as unknown;
  } catch {
    return null;
  }
}
