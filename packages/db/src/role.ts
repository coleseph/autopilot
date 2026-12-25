/**
 * One role, however often it is posted (T-952). The dedupe pass (T-307) points every later copy of
 * a posting at the first one (`jobs.duplicate_of`, always the root, never a chain). Matching,
 * the queue and the send steps read it here, so a user meets a role once and is never sent to
 * the same one twice. All of it runs in the caller's user transaction and names the user.
 */
import { sql } from 'drizzle-orm';
import type { Tx } from './tx.js';

/** True when the user has any application on this job or on another copy of the same role. */
export async function hasApplicationForRole(
  tx: Tx,
  userId: string,
  jobId: string,
): Promise<boolean> {
  const res = await tx.execute(sql`
    WITH me AS (SELECT coalesce(duplicate_of, id) AS root FROM jobs WHERE id = ${jobId})
    SELECT 1
      FROM applications a
      JOIN jobs j ON j.id = a.job_id
      JOIN me ON j.id = me.root OR j.duplicate_of = me.root
     WHERE a.user_id = ${userId}
     LIMIT 1`);
  if (res.rows.length > 0) return true;
  // A job that is not in the table yet has no role; fall back to the exact job.
  const exact = await tx.execute(
    sql`SELECT 1 FROM applications WHERE user_id = ${userId} AND job_id = ${jobId} LIMIT 1`,
  );
  return exact.rows.length > 0;
}

/**
 * True when the same user has sent, or may have sent, an application for ANOTHER copy of this
 * application's role (a different job row that dedupe pointed at the same original). One application per job is
 * enforced where it is accepted (`hasApplicationForRole`). Callers refuse before any form is opened.
 */
export async function roleSentElsewhere(tx: Tx, applicationId: string): Promise<boolean> {
  const res = await tx.execute(sql`
    SELECT 1
      FROM applications me
      JOIN jobs mj ON mj.id = me.job_id
      JOIN jobs j ON j.id = coalesce(mj.duplicate_of, mj.id) OR j.duplicate_of = coalesce(mj.duplicate_of, mj.id)
      JOIN applications a ON a.job_id = j.id AND a.user_id = me.user_id AND a.id <> me.id
     WHERE me.id = ${applicationId} AND a.job_id <> me.job_id
       AND (EXISTS (SELECT 1 FROM application_events e
                     WHERE e.application_id = a.id AND e.event = 'start_submit')
            OR EXISTS (SELECT 1 FROM application_events e
                        WHERE e.application_id = a.id AND e.event = 'mark_submitted_manually'
                          AND NOT EXISTS (SELECT 1 FROM application_events u
                                           WHERE u.application_id = a.id
                                             AND u.event = 'undo_observed_submit'
                                             AND (u.created_at, u.id) > (e.created_at, e.id))))
     LIMIT 1`);
  return res.rows.length > 0;
}
