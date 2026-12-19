/**
 * Cover letter template approval (T-403 AC 1): the first letter written for a profile needs the
 * user's approval; later letters for that profile are still validated but need no new approval.
 * Call inside withUserTx, so RLS limits the profile to the user.
 */
import { sql } from 'drizzle-orm';
import type { Tx } from './tx.js';

export type CoverApproval = 'approved' | 'needed' | 'profile_not_found';

export async function getCoverApproval(tx: Tx, profileId: string): Promise<CoverApproval> {
  const res = await tx.execute<{ approved_at: Date | null }>(sql`
    SELECT cover_template_approved_at AS approved_at FROM profiles WHERE id = ${profileId}`);
  const row = res.rows[0];
  if (row === undefined) return 'profile_not_found';
  return row.approved_at === null ? 'needed' : 'approved';
}

/** Idempotent: keeps the first approval time. Returns false when the profile is not the user's. */
export async function approveCoverTemplate(tx: Tx, profileId: string): Promise<boolean> {
  const res = await tx.execute(sql`
    UPDATE profiles
       SET cover_template_approved_at = coalesce(cover_template_approved_at, now())
     WHERE id = ${profileId}`);
  return (res.rowCount ?? 0) > 0;
}
