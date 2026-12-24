/**
 * Account flags (CO-27, AB-06). A flag is set when CO-24 saw an account's mailbox held by another
 * account. Nothing here reads a flag back to a caller: the table has no grant for any app role, and
 * the only reader is a server-side definer that lowers abuse-sensitive weight (posting reports,
 * exemplar promotion). So no response can show a user their flag or that another account exists.
 */
import { sql } from 'drizzle-orm';
import type { Tx } from './tx.js';

/**
 * Flags the current user as sharing a mailbox. True when a flag was set or restored, false when
 * one was already in force. The function refuses any user but the caller.
 */
export async function flagSharedMailbox(tx: Tx, userId: string): Promise<boolean> {
  const res = await tx.execute<{ flagged: boolean }>(
    sql`SELECT app_flag_shared_mailbox(${userId}::uuid) AS flagged`,
  );
  return res.rows[0]?.flagged === true;
}
