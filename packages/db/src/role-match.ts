import { sql } from 'drizzle-orm';
import { boardVisibleTo } from './board-visibility.js';
import { notAutoFlagged } from './posting-auto-flag.js';
import type { Tx } from './tx.js';

/** What Apply from a search result found for a role (T-962). */
export type RoleMatch =
  | { readonly kind: 'match'; readonly matchId: string }
  /** No copy of the role has a scored match for this profile. */
  | { readonly kind: 'none' }
  /** Scored copies exist, but each one is flagged as unsafe, reported by this person, or on a board they cannot see. */
  | { readonly kind: 'unsafe' };

/**
 * The profile's scored match for a role. A role stands for every copy of a posting, so the match may
 * sit on any job of the role or of a role merged into it. The queue's own safety filters apply here
 * too (`loadQueueCandidates`): a copy flagged as unsafe, reported by this person, or on a board
 * nobody confirmed for them is never taken, so search cannot name a posting the queue would not
 * offer. With good and bad copies the best good one is taken. Never creates a match: only the matcher does.
 */
export async function findMatchForRole(
  tx: Tx,
  userId: string,
  profileId: string,
  roleId: string,
): Promise<RoleMatch> {
  const res = await tx.execute<{ id: string; safe: boolean }>(sql`
    SELECT m.id,
           (NOT EXISTS (SELECT 1 FROM posting_reports r
                         WHERE r.user_id = ${userId} AND r.job_id = m.job_id)
            AND ${notAutoFlagged('j')}
            AND ${boardVisibleTo('j', userId)}) AS safe
      FROM matches m
      JOIN jobs j ON j.id = m.job_id
      JOIN job_roles r ON r.id = j.role_id
     WHERE m.user_id = ${userId}
       AND m.profile_id = ${profileId}
       AND m.status = 'scored'
       AND m.score IS NOT NULL
       AND j.closed_at IS NULL
       AND j.duplicate_of IS NULL
       AND coalesce(r.merged_into, r.id) = (SELECT coalesce(merged_into, id) FROM job_roles WHERE id = ${roleId})
     ORDER BY m.score DESC, m.id`);
  if (res.rows.length === 0) return { kind: 'none' };
  const good = res.rows.find((r) => r.safe);
  return good === undefined ? { kind: 'unsafe' } : { kind: 'match', matchId: good.id };
}
