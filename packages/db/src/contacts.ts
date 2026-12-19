/**
 * Contacts and the global suppression list (T-604, docs/design/T-604.md sections 6, 7 and 9).
 * Contacts are third-party personal data (AB-14): one row per user, never shared, and the address is
 * shown masked unless the user typed it. The suppression list is system-owned; nothing here reads
 * it directly. `isSuppressed` and `suppressContact` call two definer functions, so the API can honour
 * an opt-out without being able to list who opted out.
 *
 * Call inside withUserTx. The email hash is computed by the caller with the platform contact key
 * (`contactEmailHash`); the key never reaches this module.
 */
import { sql } from 'drizzle-orm';
import { keyedHash } from './auth-repo.js';
import type { Hmac } from './schema/columns.js';
import type { Tx } from './tx.js';

export const NEW_CONTACT_WEEKLY_CAP = 15;
export const USER_CONTACT_WEEKLY_CAP = 30;
const WINDOW_DAYS = 7;

export type ContactSource = 'user' | 'company_page';
export type RoleBucket = 'hiring_manager' | 'recruiter' | 'team_member' | 'role_address';
export type SuppressionSource = 'recipient_link' | 'recipient_reply' | 'user_marked' | 'admin';

/**
 * The one normalisation shared by contacts, the opt-out page and the cooldown target: trim and
 * lowercase. No Gmail dot folding and no +tag stripping, so an opt-out and a contact always agree.
 */
export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

/** HMAC-SHA256 of the normalised address under one version of the platform contact key. */
export function contactEmailHash(key: Uint8Array, email: string): Hmac {
  return keyedHash(key, normalizeEmail(email));
}

/** `j•••@acme.com`: the first character of the local part and the whole domain. */
export function maskEmail(email: string): string {
  const at = email.lastIndexOf('@');
  if (at < 1) return '•••';
  return `${email.slice(0, 1)}•••${email.slice(at)}`;
}

const bytea = (h: Uint8Array) => sql`${Buffer.from(h)}`;

/** Is the address suppressed under any of these hashes (one per retained key version)? */
export async function isSuppressed(tx: Tx, hashes: readonly Hmac[]): Promise<boolean> {
  if (hashes.length === 0) return false;
  const list = sql.join(hashes.map(bytea), sql`, `);
  const res = await tx.execute<{ s: boolean }>(
    sql`SELECT app_contact_is_suppressed(ARRAY[${list}]::bytea[]) AS s`,
  );
  return res.rows[0]?.s === true;
}

/** Records an opt-out for every user. Idempotent. */
export async function suppressContact(
  tx: Tx,
  hash: Hmac,
  source: SuppressionSource,
  keyVersion: number,
): Promise<void> {
  await tx.execute(sql`SELECT app_contact_suppress(${bytea(hash)}, ${source}, ${keyVersion})`);
}

export interface ContactInput {
  readonly companyId: string | null;
  readonly jobId: string | null;
  readonly name: string;
  readonly roleTitle: string | null;
  /** Null for a person found without a published address: stored, not draftable. */
  readonly email: string | null;
  /** Hash of `email` under the current key; null exactly when `email` is null. */
  readonly emailHash: Hmac | null;
  readonly roleBucket: RoleBucket | null;
  readonly source: ContactSource;
  readonly sourceUrl: string | null;
}

export interface PersistResult {
  readonly inserted: number;
  /** Already stored for this user (same address). */
  readonly duplicates: number;
  /** Not stored because the weekly cap was reached. */
  readonly capped: number;
}

export interface WeeklyCounts {
  readonly discovered: number;
  readonly userAdded: number;
}

export async function weeklyContactCounts(tx: Tx): Promise<WeeklyCounts> {
  const res = await tx.execute<{ source: string; n: string }>(sql`
    SELECT source, count(*)::text AS n FROM contacts
     WHERE created_at > now() - make_interval(days => ${WINDOW_DAYS})
     GROUP BY source`);
  let discovered = 0;
  let userAdded = 0;
  for (const r of res.rows) {
    if (r.source === 'user') userAdded += Number(r.n);
    else discovered += Number(r.n);
  }
  return { discovered, userAdded };
}

async function insertOne(tx: Tx, userId: string, c: ContactInput): Promise<boolean> {
  if ((c.email === null) !== (c.emailHash === null)) {
    throw new Error('email and email hash must both be set or both be null');
  }
  const hash = c.emailHash === null ? sql`NULL` : bytea(c.emailHash);
  const suppressed =
    c.emailHash === null ? sql`false` : sql`app_contact_is_suppressed(ARRAY[${hash}]::bytea[])`;
  const res = await tx.execute(sql`
    INSERT INTO contacts
      (user_id, company_id, job_id, name, role_title, email, email_hash, role_bucket, source,
       source_url, suppressed)
    VALUES (${userId}, ${c.companyId}, ${c.jobId}, ${c.name}, ${c.roleTitle}, ${c.email},
            ${hash}, ${c.roleBucket}, ${c.source}, ${c.sourceUrl}, ${suppressed})
    ON CONFLICT (user_id, email_hash) WHERE email_hash IS NOT NULL DO NOTHING`);
  return (res.rowCount ?? 0) > 0;
}

/**
 * Stores discovered candidates (never `source = 'user'`) until the weekly discovery cap is reached;
 * the rest are counted as `capped` and not stored (design section 7).
 */
export async function persistCandidates(
  tx: Tx,
  userId: string,
  candidates: readonly ContactInput[],
): Promise<PersistResult> {
  const { discovered } = await weeklyContactCounts(tx);
  let room = Math.max(0, NEW_CONTACT_WEEKLY_CAP - discovered);
  let inserted = 0;
  let duplicates = 0;
  let capped = 0;
  for (const c of candidates) {
    if (c.source === 'user') throw new Error('user contacts are added with addUserContact');
    if (room === 0) {
      capped += 1;
      continue;
    }
    if (await insertOne(tx, userId, c)) {
      inserted += 1;
      room -= 1;
    } else duplicates += 1;
  }
  return { inserted, duplicates, capped };
}

export type AddContactResult = 'added' | 'duplicate' | 'cap';

/** The user's own contact: capped at 30 a week, separately from discovery. */
export async function addUserContact(
  tx: Tx,
  userId: string,
  c: ContactInput,
): Promise<AddContactResult> {
  if (c.source !== 'user') throw new Error('addUserContact stores source user only');
  const { userAdded } = await weeklyContactCounts(tx);
  if (userAdded >= USER_CONTACT_WEEKLY_CAP) return 'cap';
  return (await insertOne(tx, userId, c)) ? 'added' : 'duplicate';
}

export interface ContactView {
  readonly id: string;
  readonly name: string;
  readonly roleTitle: string | null;
  readonly roleBucket: RoleBucket | null;
  readonly source: ContactSource;
  readonly sourceUrl: string | null;
  readonly jobId: string | null;
  /** Typed by the user: shown back. Discovered: masked. Null when there is no address. */
  readonly email: string | null;
  readonly hasEmail: boolean;
  readonly suppressed: boolean;
}

export async function listContacts(tx: Tx, limit = 200, offset = 0): Promise<ContactView[]> {
  const res = await tx.execute<{
    id: string;
    name: string;
    role_title: string | null;
    role_bucket: RoleBucket | null;
    source: ContactSource;
    source_url: string | null;
    job_id: string | null;
    email: string | null;
    suppressed: boolean;
  }>(sql`
    SELECT id, name, role_title, role_bucket, source, source_url, job_id, email, suppressed
      FROM contacts ORDER BY created_at DESC, id LIMIT ${limit} OFFSET ${offset}`);
  return res.rows.map((r) => ({
    id: r.id,
    name: r.name,
    roleTitle: r.role_title,
    roleBucket: r.role_bucket,
    source: r.source,
    sourceUrl: r.source_url,
    jobId: r.job_id,
    email: r.email === null ? null : r.source === 'user' ? r.email : maskEmail(r.email),
    hasEmail: r.email !== null,
    suppressed: r.suppressed,
  }));
}

/**
 * The full address, for the approve and execute paths only (design section 9). Null when the
 * contact is not the caller's (RLS), has no address, or is suppressed under any of these hashes.
 */
export async function revealEmail(
  tx: Tx,
  contactId: string,
  suppressionHashes: readonly Hmac[],
): Promise<string | null> {
  const res = await tx.execute<{ email: string | null }>(
    sql`SELECT email FROM contacts WHERE id = ${contactId}`,
  );
  const email = res.rows[0]?.email ?? null;
  if (email === null) return null;
  return (await isSuppressed(tx, suppressionHashes)) ? null : email;
}

/** The address of one of the caller's own contacts (RLS), for the server-side paths only. */
export async function getOwnContactAddress(
  tx: Tx,
  contactId: string,
): Promise<{ readonly found: boolean; readonly email: string | null }> {
  const res = await tx.execute<{ email: string | null }>(
    sql`SELECT email FROM contacts WHERE id = ${contactId}`,
  );
  const row = res.rows[0];
  return { found: row !== undefined, email: row?.email ?? null };
}

/** The user's own mark on one of their contacts ("they asked not to be contacted"). */
export async function flagContactSuppressed(tx: Tx, contactId: string): Promise<void> {
  await tx.execute(sql`UPDATE contacts SET suppressed = true WHERE id = ${contactId}`);
}

/**
 * Records that a contact was used (a draft was approved for them). The register's retention is
 * "1 year after last use"; the purge reads updated_at, which the contacts_set_updated_at trigger
 * moves with this write.
 */
export async function markContactUsed(tx: Tx, contactId: string): Promise<void> {
  await tx.execute(sql`UPDATE contacts SET last_used_at = now() WHERE id = ${contactId}`);
}
