import { sql } from 'drizzle-orm';
import type { Tx } from './tx.js';

/**
 * The profile's match for a role (T-962 Apply from a search result). A role stands for every copy of
 * a posting, so the match may sit on any job of the role or of a role merged into it. Returns the
 * best scored match, or null when the matcher has not scored any copy for this profile. Never
 * creates a match: only the matcher does that.
 */
export async function findMatchForRole(
  tx: Tx,
  userId: string,
  profileId: string,
  roleId: string,
): Promise<string | null> {
  const res = await tx.execute<{ id: string }>(sql`
    SELECT m.id
      FROM matches m
      JOIN jobs j ON j.id = m.job_id
      JOIN job_roles r ON r.id = j.role_id
     WHERE m.user_id = ${userId}
       AND m.profile_id = ${profileId}
       AND coalesce(r.merged_into, r.id) = (SELECT coalesce(merged_into, id) FROM job_roles WHERE id = ${roleId})
     ORDER BY (m.status = 'scored') DESC, m.score DESC NULLS LAST, m.id
     LIMIT 1`);
  return res.rows[0]?.id ?? null;
}
