/**
 * Known sign-in devices for the new-device notice (T-510 CO-21, docs/design/T-510-new-device.md D1–D6).
 * Every function runs in the user's own transaction (RLS on known_devices.user_id). The caller passes
 * `deviceHash`, an HMAC it computed; this module never sees the cookie id.
 */
import { sql } from 'drizzle-orm';
import type { Tx } from './tx.js';

/** At most this many rows per user; the oldest notified rows are evicted first (D2). */
export const KNOWN_DEVICES_CAP = 20;
/** At most this many new-device notices per user in a rolling hour (D6). */
export const NEW_DEVICE_NOTICES_PER_HOUR = 5;
export const NEW_DEVICE_WINDOW_MS = 60 * 60 * 1000;

export type SignInDeviceOutcome =
  /** The device was already known: nothing to send. */
  | { readonly kind: 'known' }
  /** The sign-up's own device: recorded, no notice (D3). */
  | { readonly kind: 'sign_up' }
  /** Send one notice now. `others` counts earlier new devices whose notice the cap held back. */
  | { readonly kind: 'notify'; readonly others: number }
  /** Over the hourly cap: the row stays unnotified and a summary goes out when the window ends. */
  | { readonly kind: 'held'; readonly windowEndsAt: Date };

export interface SignInDevice {
  readonly userId: string;
  /** 32-byte HMAC of the user id and the device cookie id. */
  readonly deviceHash: Uint8Array;
  /** True only when the user row was created in this same sign-in (D3). */
  readonly signUp: boolean;
  readonly now: Date;
}

/**
 * Records a successful sign-in's device and says whether to send a notice. Serialised per user with a
 * transaction advisory lock, so two concurrent sign-ins cannot both see "under the cap".
 */
export async function recordSignInDevice(tx: Tx, d: SignInDevice): Promise<SignInDeviceOutcome> {
  if (d.deviceHash.length !== 32) throw new Error('device hash must be 32 bytes');
  const now = d.now.toISOString();
  const hash = Buffer.from(d.deviceHash);
  await tx.execute(
    sql`SELECT pg_advisory_xact_lock(hashtextextended(${`known_devices:${d.userId}`}, 0))`,
  );
  const seen = await tx.execute(sql`
    UPDATE known_devices SET last_seen_at = ${now}::timestamptz
     WHERE user_id = ${d.userId} AND device_hash = ${hash}
    RETURNING id`);
  if (seen.rows.length > 0) return { kind: 'known' };

  const inserted = await tx.execute<{ id: string }>(sql`
    INSERT INTO known_devices (user_id, device_hash, first_seen_at, last_seen_at, notified_at)
    VALUES (${d.userId}, ${hash}, ${now}::timestamptz, ${now}::timestamptz,
            ${d.signUp ? now : null}::timestamptz)
    RETURNING id`);
  const id = inserted.rows[0]?.id;
  if (id === undefined) throw new Error('known device was not recorded');
  // Evict the oldest rows past the cap. Rows still waiting for a held notice, and rows notified in
  // the current window (they are the hourly cap's count), are never evicted. So eviction can cause
  // extra notices to the owner, but it can never hide a device or reopen the cap (D2, D6).
  const windowStart = new Date(d.now.getTime() - NEW_DEVICE_WINDOW_MS).toISOString();
  await tx.execute(sql`
    DELETE FROM known_devices
     WHERE user_id = ${d.userId} AND id <> ${id}
       AND notified_at IS NOT NULL AND notified_at <= ${windowStart}::timestamptz
       AND id NOT IN (SELECT id FROM known_devices WHERE user_id = ${d.userId}
                       ORDER BY last_seen_at DESC, id DESC LIMIT ${KNOWN_DEVICES_CAP})`);
  if (d.signUp) return { kind: 'sign_up' };

  const recent = await tx.execute<{ n: number; first: Date | string | null }>(sql`
    SELECT count(*)::int AS n, min(notified_at) AS first FROM known_devices
     WHERE user_id = ${d.userId} AND notified_at > ${windowStart}::timestamptz`);
  const sent = recent.rows[0]?.n ?? 0;
  if (sent >= NEW_DEVICE_NOTICES_PER_HOUR) {
    const first = recent.rows[0]?.first;
    const firstMs =
      first === null || first === undefined ? d.now.getTime() : new Date(first).getTime();
    return { kind: 'held', windowEndsAt: new Date(firstMs + NEW_DEVICE_WINDOW_MS) };
  }
  const others = await markHeldNotified(tx, d.userId, d.now);
  return { kind: 'notify', others: others - 1 };
}

/**
 * The held-notice summary (D6): marks every held row notified and returns how many there were. Zero
 * means a later notice already reported them, so nothing is sent.
 */
export async function flushHeldDevices(tx: Tx, userId: string, now: Date): Promise<number> {
  await tx.execute(
    sql`SELECT pg_advisory_xact_lock(hashtextextended(${`known_devices:${userId}`}, 0))`,
  );
  return markHeldNotified(tx, userId, now);
}

async function markHeldNotified(tx: Tx, userId: string, now: Date): Promise<number> {
  const res = await tx.execute(sql`
    UPDATE known_devices SET notified_at = ${now.toISOString()}::timestamptz
     WHERE user_id = ${userId} AND notified_at IS NULL
       AND first_seen_at <= ${now.toISOString()}::timestamptz
    RETURNING id`);
  return res.rows.length;
}

/**
 * Held devices first seen at or before `upTo` (D6 summary). The worker counts, sends, then calls
 * `flushHeldDevices` with the same `upTo`: a failed send leaves the rows held for the retry, and a
 * device held after `upTo` keeps its own summary.
 */
export async function countHeldDevices(tx: Tx, userId: string, upTo: Date): Promise<number> {
  const res = await tx.execute<{ n: number }>(sql`
    SELECT count(*)::int AS n FROM known_devices
     WHERE user_id = ${userId} AND notified_at IS NULL
       AND first_seen_at <= ${upTo.toISOString()}::timestamptz`);
  return res.rows[0]?.n ?? 0;
}

/** First and last seen dates of the user's known devices, for the privacy export (D7). No hashes. */
export async function listKnownDevices(
  tx: Tx,
  userId: string,
): Promise<{ firstSeenAt: Date; lastSeenAt: Date }[]> {
  const res = await tx.execute<{ first_seen_at: Date | string; last_seen_at: Date | string }>(sql`
    SELECT first_seen_at, last_seen_at FROM known_devices
     WHERE user_id = ${userId} ORDER BY last_seen_at DESC`);
  return res.rows.map((r) => ({
    firstSeenAt: new Date(r.first_seen_at),
    lastSeenAt: new Date(r.last_seen_at),
  }));
}
