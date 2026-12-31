/**
 * Sign-up invitations (T-991). Only the keyed hash of a code is ever here. Spending one goes through
 * `app_invite_redeem`, because the person signing up owns no invitation row.
 */
import { sql } from 'drizzle-orm';
import type { Tx } from './tx.js';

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
