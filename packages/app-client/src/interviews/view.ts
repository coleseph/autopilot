/**
 * Wording and pure helpers for the interview queue (T-506) and the prep pack (T-601 design §9).
 * Moved from web (T-905); web re-exports what its pages use.
 */
import type { QueueItemFacts, Reminder, StageFacts } from '@autopilot/core';
import { dayInZone, isTimeZone, type InterviewItem, type PrepPack } from '@autopilot/contracts';

/** A `datetime-local` value plus the browser's `getTimezoneOffset()` (minutes) as a UTC ISO time. */
export function toIso(local: string, offsetMinutes: string): string | null {
  const m = /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})$/.exec(local);
  const off = Number(offsetMinutes);
  if (m === null || !Number.isInteger(off) || Math.abs(off) > 14 * 60) return null;
  const utc = Date.parse(`${m[1]}T${m[2]}:00Z`) + off * 60_000;
  return Number.isNaN(utc) ? null : new Date(utc).toISOString();
}

/**
 * The day to reply by, in the person's zone. Rows saved before T-847 end at 23:59:59 UTC, which
 * names the day directly; later rows end at the last second of the day in the person's zone.
 */
export function replyByDay(replyBy: string | null, zone: string | null): string | null {
  if (replyBy === null) return null;
  if (replyBy.endsWith('T23:59:59.000Z')) return replyBy.slice(0, 10);
  return dayInZone(new Date(replyBy), zone);
}

/** The queue rules' view of an API item. A scheduled time in the past means the interview is over. */
export function factsOf(i: InterviewItem, now: Date): QueueItemFacts {
  return {
    scheduledAt: i.scheduledAt,
    interviewEnded: i.scheduledAt !== null && Date.parse(i.scheduledAt) < now.getTime(),
    thankYouSent: i.thankYouSentAt !== null,
    replyBy: replyByDay(i.replyBy, i.timeZone),
    timeZone: i.timeZone,
    hasSchedulingLink: i.schedulingUrl !== null,
    cancelled: i.cancelledAt != null,
  };
}

/** The stage rules' view of an API item (T-847 AC 4). */
export function stageFactsOf(i: InterviewItem, now: Date): StageFacts {
  return {
    linked: i.applicationId !== null,
    cancelled: i.cancelledAt != null,
    scheduledAt: i.scheduledAt,
    interviewEnded: i.scheduledAt !== null && Date.parse(i.scheduledAt) < now.getTime(),
    thankYouSent: i.thankYouSentAt !== null,
  };
}

/**
 * A time as the person reads it, in their zone: "Wed, Dec 30, 9:00 AM PST". An unknown or missing
 * zone reads in UTC and says so, so a wrong zone is never shown as a local time.
 */
export function whenInZone(iso: string, zone: string | null): string {
  const tz = isTimeZone(zone) ? zone : 'UTC';
  const text = new Intl.DateTimeFormat('en-US', {
    timeZone: tz,
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    timeZoneName: 'short',
  }).format(new Date(iso));
  return text;
}

export const FORMAT_LABEL: Readonly<Record<'video' | 'phone' | 'onsite', string>> = {
  video: 'Video call',
  phone: 'Phone call',
  onsite: 'In person',
};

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

export const INTERVIEW_NOTICE: Readonly<Record<string, string>> = {
  schedule: 'Saved. The interview is in your upcoming list.',
  thank_you: 'Marked as done.',
  link: 'Linked. Your prep pack starts building now.',
  kind: 'Saved. The plan now fits this kind of interview.',
  dismiss: 'Removed from your queue.',
};
export const INTERVIEW_ERROR: Readonly<Record<string, string>> = {
  invalid: 'That could not be saved. Check the time and try again.',
  not_found: 'That interview could not be found.',
  unavailable: 'Interviews are not available right now. Nothing was changed.',
};

/* ---- Prep pack ---- */

export const PREP_TABS = [
  { id: 'questions', label: 'Questions' },
  { id: 'stories', label: 'Stories' },
  { id: 'gaps', label: 'Gaps' },
  { id: 'ask', label: 'Ask them' },
  { id: 'company', label: 'Company' },
] as const;
export type PrepTab = (typeof PREP_TABS)[number]['id'];

export function tabOf(v: string | undefined): PrepTab {
  return PREP_TABS.find((t) => t.id === v)?.id ?? 'questions';
}

export const STAGE_LABEL: Readonly<Record<PrepPack['stage'], string>> = {
  unknown: 'Not sure yet (a mix)',
  recruiter_screen: 'Recruiter screen',
  hiring_manager: 'Hiring manager',
  technical: 'Technical',
  onsite: 'Onsite or final round',
};
export const STAGE_ORDER: readonly PrepPack['stage'][] = [
  'unknown',
  'recruiter_screen',
  'hiring_manager',
  'technical',
  'onsite',
];

export function isStage(v: string): v is PrepPack['stage'] {
  return (STAGE_ORDER as readonly string[]).includes(v);
}

/** What the page says about the pack's state. Null when the pack is ready to read. */
export function statusText(p: Pick<PrepPack, 'status' | 'storiesOutcome'>): string | null {
  switch (p.status) {
    case 'needs_link':
      return 'Link this interview to an application to get a prep pack.';
    case 'none':
      return 'Your prep pack is being put together. Check back in a minute.';
    case 'building':
      return 'Your prep pack is being rebuilt. Check back in a minute.';
    case 'failed':
      return 'We could not build this prep pack. Try rebuilding it.';
    case 'partial':
      return p.storiesOutcome === 'over_budget'
        ? 'You have used this month’s AI budget, so this pack has no new stories.'
        : 'Part of this pack could not be built. The rest is below.';
    case 'ready':
      return null;
  }
}

/** Plain-language text for a gap. `questionText` resolves question ids; `storyTitle` story ids. */
export function gapText(
  g: PrepPack['gaps'][number],
  questionText: (id: string) => string | undefined,
  storyTitle: (id: string) => string | undefined,
): string {
  switch (g.kind) {
    case 'requirement_unmet':
      return `The posting asks for ${g.term}. Prepare an honest answer about how you would close this gap.`;
    case 'question_unanswered':
      return `No story answers “${questionText(g.questionId) ?? 'a likely question'}” yet. Think of an example from your work.`;
    case 'no_result':
      return `“${storyTitle(g.storyId) ?? 'A story'}” has no outcome. Add the result if you know it.`;
    case 'no_citable_facts':
      return 'Your experience bank has no verified facts yet, so no stories could be written. Verify a few facts first.';
  }
}

export const BRIEF_TEXT: Readonly<Record<string, string>> = {
  thin: 'Not enough public information in the postings we have.',
  unavailable: 'The company brief could not be built this time.',
};

export const PREP_NOTICE: Readonly<Record<string, string>> = {
  rebuilding: 'Rebuilding your prep pack. Your edited stories are kept.',
  saved: 'Saved in your words.',
  hidden: 'Story hidden from your bank.',
};
export const PREP_ERROR: Readonly<Record<string, string>> = {
  invalid: 'That could not be saved. Check the text and try again.',
  limited: 'You can rebuild this prep pack 3 times a day. Try again tomorrow.',
  needs_link: 'Link this interview to an application first.',
  not_found: 'That could not be found.',
  unavailable: 'Interview prep is not available right now. Nothing was changed.',
};
