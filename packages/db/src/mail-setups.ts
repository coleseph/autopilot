/**
 * Gmail's confirmation of a forwarding address, shown once (T-1017, docs/design/T-1013.md section 8,
 * ADR-0043). The store holds the sealed code between its arrival and the one time the person who started
 * the set-up is shown it. It never sees a plain code: sealing and opening happen in the caller, with a key
 * of its own. Every function runs as a person (RLS).
 */
import { sql } from 'drizzle-orm';
import type { Tx } from './tx.js';

/** A set-up is open for this long (design section 8). */
export const SETUP_MINUTES = 30;

export interface MailSetupRow {
  readonly id: string;
  /** The test message: when it was sent and when its forwarded copy came back. */
  readonly testSentAt: Date | null;
  readonly testSeenAt: Date | null;
  readonly addressId: string;
  readonly expiresAt: Date;
  readonly hasCode: boolean;
  readonly shown: boolean;
}

type Raw = {
  id: string;
  mail_address_id: string;
  expires_at: string;
  has_code: boolean;
  shown: boolean;
  test_sent_at: string | null;
  test_seen_at: string | null;
};

const viewOf = (r: Raw): MailSetupRow => ({
  id: r.id,
  testSentAt: r.test_sent_at === null ? null : new Date(r.test_sent_at),
  testSeenAt: r.test_seen_at === null ? null : new Date(r.test_seen_at),
  addressId: r.mail_address_id,
  expiresAt: new Date(r.expires_at),
  hasCode: r.has_code,
  shown: r.shown,
});

/** A new set-up for this forwarding address. Earlier ones of the person end: starting again makes a new address. */
export async function startMailSetup(tx: Tx, userId: string, addressId: string): Promise<string> {
  await tx.execute(sql`DELETE FROM mail_setups WHERE user_id = ${userId}`);
  const res = await tx.execute<{ id: string }>(sql`
    INSERT INTO mail_setups (user_id, mail_address_id, expires_at)
    VALUES (${userId}, ${addressId}, now() + make_interval(mins => ${SETUP_MINUTES}))
    RETURNING id`);
  const id = res.rows[0]?.id;
  if (id === undefined) throw new Error('mail setup not made');
  return id;
}

/** The person's set-up that is open now, or null (an ended one is the same as none). */
export async function readOpenMailSetup(tx: Tx, userId: string): Promise<MailSetupRow | null> {
  const res = await tx.execute<Raw>(sql`
    SELECT id, mail_address_id, expires_at, (enc_code IS NOT NULL) AS has_code, (shown_at IS NOT NULL) AS shown,
           test_sent_at, test_seen_at
      FROM mail_setups
     WHERE user_id = ${userId} AND expires_at > now()
     ORDER BY created_at DESC LIMIT 1`);
  const r = res.rows[0];
  return r === undefined ? null : viewOf(r);
}

/** The set-up that is open for this forwarding address and has shown no code and holds none, or null. */
export async function openSetupFor(
  tx: Tx,
  userId: string,
  addressId: string,
): Promise<{ readonly id: string } | null> {
  const res = await tx.execute<{ id: string }>(sql`
    SELECT id FROM mail_setups
     WHERE user_id = ${userId} AND mail_address_id = ${addressId} AND expires_at > now()
       AND enc_code IS NULL AND shown_at IS NULL
     LIMIT 1`);
  return res.rows[0] ?? null;
}

/** The sorter stores the sealed code, once: only into an open set-up that holds none and showed none. */
export async function storeSetupCode(
  tx: Tx,
  setupId: string,
  sealed: { readonly enc: Uint8Array; readonly wrapped: Uint8Array },
): Promise<boolean> {
  const hex = (b: Uint8Array) => `\\x${Buffer.from(b).toString('hex')}`;
  const res = await tx.execute<{ id: string }>(sql`
    UPDATE mail_setups SET enc_code = ${hex(sealed.enc)}::bytea, wrapped_key = ${hex(sealed.wrapped)}::bytea, code_at = now()
     WHERE id = ${setupId} AND expires_at > now() AND enc_code IS NULL AND shown_at IS NULL
    RETURNING id`);
  return res.rows.length > 0;
}

/**
 * The one showing: takes the sealed code out and marks the set-up shown, in one statement, so that two
 * readers cannot both get it. Only while the set-up is open. The row holds no code afterwards.
 */
export async function takeSetupCode(
  tx: Tx,
  userId: string,
  setupId: string,
): Promise<{ readonly enc: Uint8Array; readonly wrapped: Uint8Array } | null> {
  const res = await tx.execute<{ enc: Buffer | string; wrapped: Buffer | string }>(sql`
    WITH old AS (
      SELECT id, enc_code, wrapped_key FROM mail_setups
       WHERE id = ${setupId} AND user_id = ${userId} AND expires_at > now()
         AND enc_code IS NOT NULL AND shown_at IS NULL
       FOR UPDATE
    ), gone AS (
      UPDATE mail_setups m SET enc_code = NULL, wrapped_key = NULL, shown_at = now()
        FROM old WHERE m.id = old.id RETURNING m.id
    )
    SELECT old.enc_code AS enc, old.wrapped_key AS wrapped FROM old JOIN gone ON gone.id = old.id`);
  const r = res.rows[0];
  if (r === undefined) return null;
  const bytes = (v: Buffer | string): Uint8Array =>
    typeof v === 'string' ? Buffer.from(v.replace(/^\\x/u, ''), 'hex') : new Uint8Array(v);
  return { enc: bytes(r.enc), wrapped: bytes(r.wrapped) };
}

/** Ended set-ups go (the worker's hourly clean-up). Returns how many. */
export async function deleteEndedSetups(tx: Tx): Promise<number> {
  const res = await tx.execute<{ id: string }>(
    sql`DELETE FROM mail_setups WHERE expires_at < now() - interval '1 hour' RETURNING id`,
  );
  return res.rows.length;
}

/**
 * "Send a test": keeps the hash of the one-time mark of the message we are about to send, in the person's open
 * set-up. A new test replaces the old one. False when no set-up is open.
 */
export async function markTestSent(tx: Tx, userId: string, markHash: string): Promise<boolean> {
  const res = await tx.execute<{ id: string }>(sql`
    UPDATE mail_setups SET test_hash = ${markHash}, test_sent_at = now(), test_seen_at = NULL
     WHERE user_id = ${userId} AND expires_at > now() RETURNING id`);
  return res.rows.length > 0;
}

/** The forwarded test message came back: the mark's hash names an open set-up of this person, once. */
export async function markTestSeen(tx: Tx, userId: string, markHash: string): Promise<boolean> {
  const res = await tx.execute<{ id: string }>(sql`
    UPDATE mail_setups SET test_seen_at = now()
     WHERE user_id = ${userId} AND test_hash = ${markHash} AND test_seen_at IS NULL
       AND expires_at > now() RETURNING id`);
  return res.rows.length > 0;
}

/** The test message may still go: this mark is the one of the person's open set-up and it has not come back. */
export async function testIsPending(tx: Tx, userId: string, markHash: string): Promise<boolean> {
  const res = await tx.execute<{ id: string }>(sql`
    SELECT id FROM mail_setups
     WHERE user_id = ${userId} AND test_hash = ${markHash} AND test_seen_at IS NULL AND expires_at > now()`);
  return res.rows.length > 0;
}
