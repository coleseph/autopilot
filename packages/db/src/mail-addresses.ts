/**
 * The addresses for employers' replies (T-1014, docs/design/T-1013.md section 4). Every function runs
 * in the caller's own user transaction. Hashing and sealing happen outside: this file never sees an
 * address in the clear.
 */
import { applicationEmail, type ReplyAddressChoice } from '@autopilot/core';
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

/** The account's plain address, as an answer names it. */
export const PLAIN_EMAIL_REF = 'account:email';
/** An answer that carries an address whose replies we see. A form may refuse it. */
export const isReplyAddressRef = (ref: string | null): boolean =>
  ref !== null && /^(mail_address|jobs_email):/.test(ref);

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

/**
 * Gives the person this address as the current one of its kind and puts the one before it aside.
 * False when anybody ever had the address; then nothing changed.
 */
export async function claimMailAddress(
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
): Promise<boolean> {
  const { userId, way } = row;
  const res = await tx.execute<{ taken: boolean }>(sql`
    SELECT app_mail_address_claim(${row.id}, ${way}, ${row.domain}, ${Buffer.from(row.encAddress)},
                                  ${row.addressHash}, ${row.mailboxHash}) AS taken`);
  if (res.rows[0]?.taken !== true) return false;
  if (way === 'application')
    await tx.execute(sql`
      UPDATE mail_addresses SET state = 'closed', closed_at = now()
       WHERE id IN (SELECT id FROM mail_addresses
                     WHERE user_id = ${userId} AND way = 'application' AND state <> 'closed'
                     ORDER BY created_at DESC, id DESC OFFSET ${LIVE_APPLICATION_ADDRESSES})`);
  return true;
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
  application: {
    readonly ats: string;
    readonly profileId: string | null;
    readonly jobId: string;
  },
): Promise<string | null> {
  const choice = await readReplyAddressChoice(tx, userId);
  if (choice === null) return null;
  const res = await tx.execute<{ id: string; domain: string }>(sql`
    SELECT id, domain FROM mail_addresses
     WHERE user_id = ${userId} AND way = 'application' AND state = 'active' AND replaced_at IS NULL`);
  const id = res.rows[0]?.id;
  const refusals = await tx.execute<{ way: MailWay }>(sql`
    SELECT r.way FROM mail_address_refusals r JOIN jobs j ON j.board_id = r.board_id
     WHERE j.id = ${application.jobId} AND r.domain IN ('', ${res.rows[0]?.domain ?? ''})`);
  const refused = (way: MailWay) => refusals.rows.some((r) => r.way === way);
  const kind = applicationEmail({
    ats: application.ats,
    choice,
    hasApplicationAddress: id !== undefined,
    refusedHere: { application: refused('application'), forwarding: refused('forwarding') },
  });
  if (kind === 'application') return `mail_address:${String(id)}`;
  // The tag belongs to the profile, so without one there is no tag to use.
  return kind === 'jobs' && application.profileId !== null
    ? `jobs_email:${application.profileId}`
    : null;
}

/** The answers of an application that carry an address we see replies to. */
const OURS = sql`(starts_with(answer_ref, 'mail_address:') OR starts_with(answer_ref, 'jobs_email:'))`;

/**
 * The form refused the address of this application before Submit, took the plain one and was sent
 * (T-1013 section 4.2). The application's answers then name the plain address, as the record of what
 * was sent, and the board is noted without the person. Null when the application never had another
 * address, whatever the runner says. `first` is false when the board was known already.
 */
export async function recordPlainAddressUsed(
  tx: Tx,
  userId: string,
  applicationId: string,
): Promise<{ readonly way: MailWay; readonly first: boolean } | null> {
  const found = await tx.execute<{ ref: string; board_id: string | null }>(sql`
    SELECT aa.answer_ref AS ref, j.board_id
      FROM application_answers aa
      JOIN applications a ON a.id = aa.application_id
      JOIN jobs j ON j.id = a.job_id
     WHERE aa.application_id = ${applicationId} AND aa.user_id = ${userId} AND ${OURS}
     ORDER BY aa.answer_ref DESC LIMIT 1`);
  const row = found.rows[0];
  if (row === undefined) return null;
  await tx.execute(sql`
    UPDATE application_answers SET answer_ref = ${PLAIN_EMAIL_REF}
     WHERE application_id = ${applicationId} AND user_id = ${userId} AND ${OURS}`);
  const [kind, id] = row.ref.split(':');
  const way: MailWay = kind === 'mail_address' ? 'application' : 'forwarding';
  if (row.board_id === null) return { way, first: false };
  const domain =
    way === 'forwarding'
      ? sql`''`
      : sql`(SELECT domain FROM mail_addresses WHERE id = ${id ?? ''} AND user_id = ${userId})`;
  const added = await tx.execute(sql`
    INSERT INTO mail_address_refusals (board_id, way, domain)
    VALUES (${row.board_id}, ${way}, ${domain}) ON CONFLICT DO NOTHING RETURNING way`);
  return { way, first: added.rows.length > 0 };
}
