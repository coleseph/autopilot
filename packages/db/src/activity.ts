/**
 * The user's last active UTC day (T-705 D6). The match fan-out skips users not seen for 30 days.
 * One conditional UPDATE on the caller's own row in their own transaction (users_self policy): it
 * writes at most once per UTC day, and is a no-op read otherwise.
 */
import { sql } from 'drizzle-orm';
import type { Tx } from './tx.js';

/** True when this call wrote the stamp (the first request of the user's UTC day). */
export async function touchLastActive(tx: Tx, userId: string): Promise<boolean> {
  const res = await tx.execute(sql`
    UPDATE users SET last_active_at = now()
    WHERE id = ${userId}
      AND (last_active_at IS NULL
           OR last_active_at < (date_trunc('day', now() AT TIME ZONE 'utc') AT TIME ZONE 'utc'))`);
  return (res.rowCount ?? 0) > 0;
}
