/**
 * The addresses for employers' replies (T-1014, docs/design/T-1013.md section 4). Every function runs
 * in the caller's own user transaction. Hashing and sealing happen outside: this file never sees an
 * address in the clear.
 */
import { applicationEmail, jobsAddress, type ReplyAddressChoice } from '@autopilot/core';
import type { Ciphertext, FieldRef } from '@autopilot/crypto';
import { sql } from 'drizzle-orm';
import type { Tx } from './tx.js';

type MailWay = 'application' | 'forwarding';
/** Employers may still write to an old address, so five stay open; the sixth closes the oldest. */
const LIVE_APPLICATION_ADDRESSES = 5;
/** One rule set-up takes one address. Trying again is fine, filling the table of hashes is not. */
const FORWARDING_ADDRESSES_A_DAY = 10;

export interface MailAddressRow {
  readonly id: string;
  readonly way: MailWay;
  readonly domain: string;
  readonly encAddress: Ciphertext;
  readonly state: 'active' | 'paused' | 'closed';
  readonly replaced: boolean;
  readonly createdAt: Date;
}

/** Binds a sealed address to its row. */
export const mailAddressRef = (userId: string, id: string): FieldRef => ({
  userId,
  table: 'mail_addresses',
  column: 'enc_address',
  rowId: id,
});

const hex = (value: string) => sql`decode(${value}, 'hex')`;

/** Every address the person has, the newest first. */
export async function listMailAddresses(tx: Tx, userId: string): Promise<MailAddressRow[]> {
  const res = await tx.execute<{
    id: string;
    way: MailWay;
    domain: string;
    enc_address: Uint8Array;
    state: MailAddressRow['state'];
    replaced: boolean;
    created_at: Date | string;
  }>(sql`
    SELECT id, way, domain, enc_address, state, replaced_at IS NOT NULL AS replaced, created_at
      FROM mail_addresses WHERE user_id = ${userId} ORDER BY created_at DESC, id DESC`);
  return res.rows.map((r) => ({
    id: r.id,
    way: r.way,
    domain: r.domain,
    encAddress: new Uint8Array(r.enc_address) as Ciphertext,
    state: r.state,
    replaced: r.replaced,
    createdAt: new Date(r.created_at),
  }));
}

/** Takes an address for the caller, for good; false when anybody ever had it. */
export async function claimMailAddress(tx: Tx, addressHash: string): Promise<boolean> {
  const res = await tx.execute<{ taken: boolean }>(
    sql`SELECT app_mail_address_claim(${addressHash}) AS taken`,
  );
  return res.rows[0]?.taken === true;
}

/**
 * When the person may make another address of this kind, or null for now. An application address
 * once a week, because employers keep each one for years. Locks the person's settings row first, so
 * two requests at once cannot both pass.
 */
export async function nextMailAddressAt(
  tx: Tx,
  userId: string,
  way: MailWay,
): Promise<Date | null> {
  await tx.execute(sql`
    INSERT INTO user_settings (user_id) VALUES (${userId})
    ON CONFLICT (user_id) DO UPDATE SET user_id = excluded.user_id`);
  const [nth, wait] = way === 'application' ? [1, '7 days'] : [FORWARDING_ADDRESSES_A_DAY, '1 day'];
  const res = await tx.execute<{ at: Date | string }>(sql`
    SELECT created_at + ${wait}::interval AS at FROM mail_addresses
     WHERE user_id = ${userId} AND way = ${way} AND created_at > now() - ${wait}::interval
     ORDER BY created_at DESC OFFSET ${nth - 1} LIMIT 1`);
  const at = res.rows[0]?.at;
  return at === undefined ? null : new Date(at);
}

/** Stores a claimed address as the current one of its kind and puts the one before it aside. */
export async function insertMailAddress(
  tx: Tx,
  row: {
    readonly id: string;
    readonly userId: string;
    readonly way: MailWay;
    readonly domain: string;
    readonly encAddress: Ciphertext;
    readonly addressHash: string;
    /** Forwarding only: the hash of the person's own mailbox. */
    readonly mailboxHash: string | null;
  },
): Promise<void> {
  const { userId, way } = row;
  // Employers have the old application address, so it stays open. A forwarding address is known to
  // one mail rule, which the person changes, so the old one closes at once.
  await tx.execute(
    way === 'application'
      ? sql`UPDATE mail_addresses SET replaced_at = now()
             WHERE user_id = ${userId} AND way = ${way} AND replaced_at IS NULL`
      : sql`UPDATE mail_addresses SET replaced_at = now(), state = 'closed', closed_at = now()
             WHERE user_id = ${userId} AND way = ${way} AND state <> 'closed'`,
  );
  await tx.execute(sql`
    INSERT INTO mail_addresses (id, user_id, way, domain, enc_address, address_hash, mailbox_hash)
    VALUES (${row.id}, ${userId}, ${way}, ${row.domain}, ${Buffer.from(row.encAddress)},
            ${hex(row.addressHash)}, ${row.mailboxHash === null ? null : hex(row.mailboxHash)})`);
  if (way === 'application')
    await tx.execute(sql`
      UPDATE mail_addresses SET state = 'closed', closed_at = now()
       WHERE id IN (SELECT id FROM mail_addresses
                     WHERE user_id = ${userId} AND way = 'application' AND state <> 'closed'
                     ORDER BY created_at DESC, id DESC OFFSET ${LIVE_APPLICATION_ADDRESSES})`);
}

/** The +jobs addresses a forwarded copy may be addressed to. Old ones stay: employers have them. */
export async function addMailRuleTargets(
  tx: Tx,
  userId: string,
  jobsHashes: readonly string[],
): Promise<void> {
  for (const hash of jobsHashes)
    await tx.execute(sql`
      INSERT INTO mail_rule_targets (user_id, jobs_hash) VALUES (${userId}, ${hex(hash)})
      ON CONFLICT (user_id, jobs_hash) DO NOTHING`);
}

export async function readReplyAddressChoice(tx: Tx, userId: string): Promise<ReplyAddressChoice> {
  const res = await tx.execute<{ choice: ReplyAddressChoice }>(
    sql`SELECT reply_address AS choice FROM user_settings WHERE user_id = ${userId}`,
  );
  return res.rows[0]?.choice ?? null;
}

/** Counts for new applications only: an address on an application is stored with it. */
export async function setReplyAddressChoice(
  tx: Tx,
  userId: string,
  choice: ReplyAddressChoice,
): Promise<void> {
  await tx.execute(sql`
    INSERT INTO user_settings (user_id, reply_address) VALUES (${userId}, ${choice})
    ON CONFLICT (user_id) DO UPDATE SET reply_address = excluded.reply_address`);
}

/**
 * The reference an email field of this application gets when it is not the plain `account:email`, or
 * null. It names a row and not "the current address", so a later choice changes no application that
 * is already prepared.
 */
export async function replyEmailRef(
  tx: Tx,
  userId: string,
  application: { readonly ats: string; readonly profileId: string | null },
): Promise<string | null> {
  const choice = await readReplyAddressChoice(tx, userId);
  if (choice === null) return null;
  const res = await tx.execute<{ id: string }>(sql`
    SELECT id FROM mail_addresses
     WHERE user_id = ${userId} AND way = 'application' AND state = 'active' AND replaced_at IS NULL`);
  const id = res.rows[0]?.id;
  const kind = applicationEmail({
    ats: application.ats,
    choice,
    hasApplicationAddress: id !== undefined,
  });
  if (kind === 'application') return `mail_address:${String(id)}`;
  // The tag belongs to the profile, so without one there is no tag to use.
  return kind === 'jobs' && application.profileId !== null
    ? `jobs_email:${application.profileId}`
    : null;
}

/** The account's email and every +jobs address its profiles put on forms (T-1017); the default one is always there. */
export async function jobsAddressesOf(
  tx: Tx,
  userId: string,
): Promise<{ accountEmail: string; legalName: string; jobsAddresses: string[] } | null> {
  const u = await tx.execute<{ email: string; legal_name: string | null }>(
    sql`SELECT email, legal_name FROM users WHERE id = ${userId}`,
  );
  const accountEmail = u.rows[0]?.email;
  if (accountEmail === undefined) return null;
  const p = await tx.execute<{ tagged: string | null }>(
    sql`SELECT contact_email_override AS tagged FROM profiles WHERE user_id = ${userId}`,
  );
  const all = new Set<string>([jobsAddress(accountEmail)]);
  for (const r of p.rows) if (r.tagged !== null) all.add(r.tagged.toLowerCase());
  return { accountEmail, legalName: u.rows[0]?.legal_name ?? '', jobsAddresses: [...all] };
}
