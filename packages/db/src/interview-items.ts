/**
 * Interview action queue repository (T-506). One item per interview-request email, created by the
 * Gmail triage worker from values it extracted in memory (a verified scheduling link and a
 * reply-by date); no email text is stored. Reads and updates run in the caller's RLS transaction
 * and name the user, so a guessed id from another account matches nothing.
 */
import { and, desc, eq, sql } from 'drizzle-orm';
import { interviewItems } from './schema/coach.js';
import type { Tx } from './tx.js';

export type InterviewStatus = 'to_schedule' | 'scheduled' | 'done' | 'dismissed';
export type InterviewProvider = 'calendly' | 'goodtime' | 'greenhouse' | 'other';

export interface InterviewItemRow {
  readonly id: string;
  readonly applicationId: string | null;
  readonly schedulingUrl: string | null;
  readonly provider: InterviewProvider | null;
  readonly senderVerified: boolean;
  readonly replyBy: Date | null;
  readonly scheduledAt: Date | null;
  readonly thankYouSentAt: Date | null;
  readonly status: InterviewStatus;
  readonly createdAt: Date;
}

export interface NewInterviewItem {
  readonly userId: string;
  readonly emailEventId: string;
  readonly applicationId: string | null;
  readonly schedulingUrl: string | null;
  readonly provider: InterviewProvider | null;
  readonly senderVerified: boolean;
  readonly replyBy: Date | null;
}

/** Idempotent per email event: returns the new id, or null when the email already has an item. */
export async function insertInterviewItem(tx: Tx, i: NewInterviewItem): Promise<string | null> {
  const rows = await tx
    .insert(interviewItems)
    .values({
      userId: i.userId,
      emailEventId: i.emailEventId,
      applicationId: i.applicationId,
      schedulingUrl: i.schedulingUrl,
      provider: i.provider,
      senderVerified: i.senderVerified,
      deadlineAt: i.replyBy,
      status: 'to_schedule',
    })
    .onConflictDoNothing()
    .returning({ id: interviewItems.id });
  return rows[0]?.id ?? null;
}

const columns = {
  id: interviewItems.id,
  applicationId: interviewItems.applicationId,
  schedulingUrl: interviewItems.schedulingUrl,
  provider: interviewItems.provider,
  senderVerified: interviewItems.senderVerified,
  replyBy: interviewItems.deadlineAt,
  scheduledAt: interviewItems.scheduledAt,
  thankYouSentAt: interviewItems.thankYouSentAt,
  status: interviewItems.status,
  createdAt: interviewItems.createdAt,
};

/** Open items, newest first. Dismissed and finished items are not listed. */
export async function listInterviewItems(tx: Tx, userId: string): Promise<InterviewItemRow[]> {
  const rows = await tx
    .select(columns)
    .from(interviewItems)
    .where(
      and(
        eq(interviewItems.userId, userId),
        sql`${interviewItems.status} in ('to_schedule','scheduled')`,
      ),
    )
    .orderBy(desc(interviewItems.createdAt))
    .limit(200);
  return rows as InterviewItemRow[];
}

export async function interviewItemOwned(tx: Tx, userId: string, id: string): Promise<boolean> {
  const rows = await tx
    .select({ id: interviewItems.id })
    .from(interviewItems)
    .where(and(eq(interviewItems.userId, userId), eq(interviewItems.id, id)))
    .limit(1);
  return rows.length > 0;
}

/** The user picked a time. Returns false when the item is not theirs or is closed. */
export async function markInterviewScheduled(
  tx: Tx,
  userId: string,
  id: string,
  scheduledAt: Date,
): Promise<boolean> {
  const rows = await tx
    .update(interviewItems)
    .set({ scheduledAt, status: 'scheduled' })
    .where(
      and(
        eq(interviewItems.userId, userId),
        eq(interviewItems.id, id),
        sql`${interviewItems.status} in ('to_schedule','scheduled')`,
      ),
    )
    .returning({ id: interviewItems.id });
  return rows.length > 0;
}

/** The user sent their thank-you note: the item is done. */
export async function markInterviewThankYouSent(
  tx: Tx,
  userId: string,
  id: string,
  at: Date,
): Promise<boolean> {
  const rows = await tx
    .update(interviewItems)
    .set({ thankYouSentAt: at, status: 'done' })
    .where(
      and(
        eq(interviewItems.userId, userId),
        eq(interviewItems.id, id),
        eq(interviewItems.status, 'scheduled'),
      ),
    )
    .returning({ id: interviewItems.id });
  return rows.length > 0;
}

export async function dismissInterviewItem(tx: Tx, userId: string, id: string): Promise<boolean> {
  const rows = await tx
    .update(interviewItems)
    .set({ status: 'dismissed' })
    .where(
      and(
        eq(interviewItems.userId, userId),
        eq(interviewItems.id, id),
        sql`${interviewItems.status} in ('to_schedule','scheduled')`,
      ),
    )
    .returning({ id: interviewItems.id });
  return rows.length > 0;
}
