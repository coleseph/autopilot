/**
 * Sign-up invitations (T-991). Only the keyed hash of a code is ever here. Spending one goes through
 * `app_invite_redeem`, because the person signing up owns no invitation row.
 */
import { createHmac, hkdfSync, randomInt } from 'node:crypto';
import { sql } from 'drizzle-orm';
import type { Tx } from './tx.js';

/**
 * The label of the key that hashes codes. It is derived from `INVITE_CODE_KEY`; in development only,
 * with that unset, the API derives it from `AUTH_COUNTER_KEY` instead.
 */
export const INVITE_KEY_INFO = 'autopilot/invite/v1';

export const deriveInviteKey = (secret: string): Buffer =>
  Buffer.from(hkdfSync('sha256', secret, Buffer.alloc(0), INVITE_KEY_INFO, 32));

/** A code as typed: case, spaces and dashes do not matter. */
export const inviteHash = (key: Uint8Array, code: string): Buffer =>
  createHmac('sha256', key).update(code.replace(/[\s-]/gu, '').toUpperCase()).digest();

/** No 0/O or 1/I, so a code can be read aloud. 12 characters are 60 bits. */
const ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';

export function newInviteCode(): string {
  const group = () =>
    Array.from({ length: 4 }, () => ALPHABET[randomInt(ALPHABET.length)]).join('');
  return `${group()}-${group()}-${group()}`;
}

/**
 * Marks a live code as used by the account of this user transaction. False when the code is
 * unknown, used, expired or cancelled. Call it in the transaction that creates the user row, and
 * roll that back on false.
 */
export async function redeemInvite(tx: Tx, codeHash: Uint8Array): Promise<boolean> {
  const res = await tx.execute<{ ok: boolean }>(
    sql`SELECT app_invite_redeem(${Buffer.from(codeHash)}) AS ok`,
  );
  return res.rows[0]?.ok === true;
}
