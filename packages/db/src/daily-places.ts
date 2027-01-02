/**
 * T-1010: what counts against the send approval's daily limit. One rule, read by the send check
 * (send-facts.ts) and by the placer's count (queue-reserve.ts), so they cannot drift apart.
 */
import { sql, type SQL } from 'drizzle-orm';
import type { Tx } from './tx.js';

/**
 * True for an application `a` that takes one of today's places under the approval's daily
 * limit, whoever sent it. Either it was sent today (`submitted_at`, set by the state machine for a
 * send that succeeded, one the extension saw and one the person marked as sent, and cleared when
 * such a mark is taken back), or an automatic send of it passed its click today (`start_submit`
 * under an approval), which holds its place before and whatever the result. One application is one
 * place, however many attempts it had.
 */
export function takesPlaceToday(utcDayStart: Date): SQL {
  const from = utcDayStart.toISOString();
  return sql`(a.submitted_at >= ${from}
    OR EXISTS (SELECT 1 FROM application_events se
                WHERE se.application_id = a.id AND se.user_id = a.user_id
                  AND se.event = 'start_submit' AND se.approval_id IS NOT NULL
                  AND se.created_at >= ${from}))`;
}

/**
 * Today's places already taken, by any way of sending, not counting `applicationId` itself: it is
 * asking for its own place, and a second attempt takes no second one. The send check reads this
 * under the approval row lock, which every automatic send of the person holds, so two of them
 * cannot both take the last place. The person's own sends take no lock and are never refused here:
 * the limit holds back automatic sends only.
 */
export async function placesTakenToday(
  tx: Tx,
  userId: string,
  applicationId: string | null,
  utcDayStart: Date,
): Promise<number> {
  const today = await tx.execute<{ n: number }>(sql`
    SELECT count(*)::int AS n FROM applications a
     WHERE a.user_id = ${userId} AND a.id IS DISTINCT FROM ${applicationId}
       AND ${takesPlaceToday(utcDayStart)}`);
  return today.rows[0]?.n ?? 0;
}
