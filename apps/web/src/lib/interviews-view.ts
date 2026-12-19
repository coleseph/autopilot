/** Pure helpers for the interview queue page (T-506). */
import type { QueueItemFacts, Reminder } from '@autopilot/core';
import type { InterviewItem } from '@autopilot/contracts';

/** A `datetime-local` value plus the browser's `getTimezoneOffset()` (minutes) as a UTC ISO time. */
export function toIso(local: string, offsetMinutes: string): string | null {
  const m = /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})$/.exec(local);
  const off = Number(offsetMinutes);
  if (m === null || !Number.isInteger(off) || Math.abs(off) > 14 * 60) return null;
  const utc = Date.parse(`${m[1]}T${m[2]}:00Z`) + off * 60_000;
  return Number.isNaN(utc) ? null : new Date(utc).toISOString();
}

/** The queue rules' view of an API item. A scheduled time in the past means the interview is over. */
export function factsOf(i: InterviewItem, now: Date): QueueItemFacts {
  return {
    scheduledAt: i.scheduledAt,
    interviewEnded: i.scheduledAt !== null && Date.parse(i.scheduledAt) < now.getTime(),
    thankYouSent: i.thankYouSentAt !== null,
    replyBy: i.replyBy === null ? null : i.replyBy.slice(0, 10),
    hasSchedulingLink: i.schedulingUrl !== null,
  };
}

export function reminderText(r: Reminder): string {
  switch (r.kind) {
    case 'reply_overdue':
      return `Reply overdue by ${String(r.days)} day${r.days === 1 ? '' : 's'}`;
    case 'reply_soon':
      return `Reply due in ${String(r.hours)} hours`;
    case 'interview_soon':
      return `Interview in ${String(r.hours)} hours`;
    case 'send_thank_you':
      return 'Send a thank-you note';
  }
}

export const NOTICE: Readonly<Record<string, string>> = {
  schedule: 'Saved. The interview is in your upcoming list.',
  thank_you: 'Marked as done.',
  dismiss: 'Removed from your queue.',
};
export const ERROR: Readonly<Record<string, string>> = {
  invalid: 'That could not be saved. Check the time and try again.',
  not_found: 'That interview could not be found.',
  unavailable: 'Interviews are not available right now. Nothing was changed.',
};
