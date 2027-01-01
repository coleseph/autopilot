/**
 * Interview action queue rules (T-506): which bucket an item is in, and which reminder is due.
 * Pure. An item is created from an interview-request email event (classifier category
 * `interview_scheduling`, T-502) with the links and deadline from `extract.ts`.
 */
import { endOfDayInZone } from '@autopilot/contracts';

export type QueueBucket = 'ready_to_schedule' | 'upcoming' | 'follow_up';

export interface QueueItemFacts {
  /** `scheduled_at` is set once the user confirms a time (or a calendar invite arrives). */
  readonly scheduledAt: string | null;
  readonly interviewEnded: boolean;
  readonly thankYouSent: boolean;
  /** The calendar day (YYYY-MM-DD) in `timeZone` by which to reply; the day ends at 23:59:59 there. */
  readonly replyBy: string | null;
  /** The person's IANA zone (T-847). Null or unknown means UTC. */
  readonly timeZone?: string | null;
  readonly hasSchedulingLink: boolean;
  /** The employer cancelled the calendar event (T-847): no reminder is due for it. */
  readonly cancelled?: boolean;
}

export function bucketOf(i: QueueItemFacts): QueueBucket {
  if (i.scheduledAt === null) return 'ready_to_schedule';
  return i.interviewEnded && !i.thankYouSent ? 'follow_up' : 'upcoming';
}

export type Reminder =
  | { readonly kind: 'reply_overdue'; readonly days: number }
  | { readonly kind: 'reply_soon'; readonly hours: number }
  | { readonly kind: 'interview_soon'; readonly hours: number }
  | { readonly kind: 'send_thank_you' };

const HOUR = 3_600_000;

/** The single most urgent reminder for an item at `now`, or null. */
export function reminderFor(i: QueueItemFacts, now: Date): Reminder | null {
  return i.cancelled === true ? null : dueReminder(i, now);
}

function dueReminder(i: QueueItemFacts, now: Date): Reminder | null {
  const b = bucketOf(i);
  if (b === 'ready_to_schedule' && i.replyBy !== null) {
    const end = endOfDayInZone(i.replyBy, i.timeZone).getTime();
    if (now.getTime() > end)
      return {
        kind: 'reply_overdue',
        days: Math.max(1, Math.floor((now.getTime() - end) / (24 * HOUR))),
      };
    const hours = Math.floor((end - now.getTime()) / HOUR);
    if (hours <= 48) return { kind: 'reply_soon', hours };
    return null;
  }
  if (b === 'upcoming' && i.scheduledAt !== null) {
    const hours = Math.floor((Date.parse(i.scheduledAt) - now.getTime()) / HOUR);
    return hours >= 0 && hours <= 24 ? { kind: 'interview_soon', hours } : null;
  }
  return b === 'follow_up' ? { kind: 'send_thank_you' } : null;
}
