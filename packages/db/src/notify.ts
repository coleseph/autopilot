/**
 * Unsubscribe tokens, email suppression and soft bounces (T-717, docs/design/T-717.md sections 5
 * and 6). Thin wrappers over the notify_* definer functions of migration 0055: the tables have no
 * grants for the app or worker roles, and every hash arrives already computed under K_notify by the
 * caller (`apps/workers/src/notify/hash.ts`). The raw token and the raw address never reach this
 * module.
 */
import { sql } from 'drizzle-orm';
import { keyedHash } from './auth-repo.js';
import { normalizeEmail } from './contacts.js';
import type { Hmac } from './schema/columns.js';
import type { Tx } from './tx.js';

export type NotifyKind = 'needs_you' | 'interview' | 'status_change' | 'digest';
export type SuppressionReason = 'hard_bounce' | 'complaint';

/** The one address normalisation for suppression: the same as contacts (trim, lowercase). */
export const normalizeNotifyAddress = normalizeEmail;

/**
 * What the database keeps of an unsubscribe token: HMAC-SHA-256 under one version of K_notify with
 * a domain label. Shared by the worker (which registers it) and the API (which redeems by it).
 */
export function unsubscribeTokenHash(key: Uint8Array, token: string): Hmac {
  return keyedHash(key, `notify-unsub-hash:v1:${token}`);
}

const bytea = (h: Uint8Array) => sql`${Buffer.from(h)}`;

/** Scope notification_send, user transaction. Creates the user's token row on first use. */
export async function unsubGeneration(tx: Tx): Promise<number> {
  const res = await tx.execute<{ g: number }>(sql`SELECT notify_unsub_generation() AS g`);
  const g = res.rows[0]?.g;
  if (g === undefined) throw new Error('notify_unsub_generation returned nothing');
  return g;
}

/** Scope notification_send. False when the generation moved on (the token was rotated meanwhile). */
export async function registerUnsubToken(
  tx: Tx,
  tokenHash: Hmac,
  generation: number,
  keyVersion: number,
): Promise<boolean> {
  const res = await tx.execute<{ ok: boolean }>(
    sql`SELECT notify_unsub_register(${bytea(tokenHash)}, ${generation}, ${keyVersion}) AS ok`,
  );
  return res.rows[0]?.ok === true;
}

/** Any user transaction: the old link then matches nothing (an email change). */
export async function rotateUnsubToken(tx: Tx): Promise<void> {
  await tx.execute(sql`SELECT notify_unsub_rotate()`);
}

/**
 * The public redeem, run as the app role. Always true, whether or not the token matched. `kind` is
 * one notification kind, or 'all'.
 */
export async function redeemUnsubscribe(
  tx: Tx,
  tokenHash: Hmac,
  kind: NotifyKind | 'all',
): Promise<void> {
  await tx.execute(sql`SELECT notify_unsubscribe(${bytea(tokenHash)}, ${kind})`);
}

/** Scope notification_send: is the address suppressed under any retained key version (1 to 8)? */
export async function isEmailSuppressed(tx: Tx, hashes: readonly Hmac[]): Promise<boolean> {
  const list = sql.join(hashes.map(bytea), sql`, `);
  const res = await tx.execute<{ s: boolean }>(
    sql`SELECT notify_is_suppressed(ARRAY[${list}]::bytea[]) AS s`,
  );
  return res.rows[0]?.s === true;
}

/** Scope notification_suppress, no user. True when this call added the suppression. */
export async function suppressEmail(
  tx: Tx,
  addressHash: Hmac,
  reason: SuppressionReason,
  sourceMessageIdHash: Hmac | null,
  keyVersion: number,
): Promise<boolean> {
  const source = sourceMessageIdHash === null ? sql`NULL` : bytea(sourceMessageIdHash);
  const res = await tx.execute<{ n: boolean }>(
    sql`SELECT notify_suppress(${bytea(addressHash)}, ${reason}, ${source}, ${keyVersion}) AS n`,
  );
  return res.rows[0]?.n === true;
}

/**
 * Scope notification_suppress, no user. Counted once per SES message id (a redelivery adds
 * nothing). True when the third soft bounce suppressed the address.
 */
export async function recordSoftBounce(
  tx: Tx,
  addressHash: Hmac,
  messageIdHash: Hmac,
  keyVersion: number,
): Promise<boolean> {
  const res = await tx.execute<{ n: boolean }>(
    sql`SELECT notify_soft_bounce(${bytea(addressHash)}, ${bytea(messageIdHash)}, ${keyVersion}) AS n`,
  );
  return res.rows[0]?.n === true;
}
