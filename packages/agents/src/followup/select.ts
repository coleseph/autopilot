/**
 * What the follow-up agent may write (T-603). Pure. Two kinds of note, both only ever drafts:
 *
 * - a thank-you, for an interview that happened in the last three days and has no thank-you yet;
 * - one check-in, for an application that has been submitted for 10 to 45 days with no reply and
 *   has never been followed up.
 *
 * Interviews come first (most recent first), then the oldest silent applications, at most five
 * (the agent's action budget). An email can suggest a run in the UI but never starts one.
 */
export const THANK_YOU_WINDOW_DAYS = 3;
export const CHECK_IN_MIN_DAYS = 10;
export const CHECK_IN_MAX_DAYS = 45;
export const MAX_FOLLOW_UPS = 5;

export interface InterviewInput {
  readonly itemId: string;
  readonly companyId: string;
  readonly companyName: string;
  readonly jobTitle: string;
  readonly scheduledAt: Date | null;
  readonly thankYouSentAt: Date | null;
  readonly status: 'to_schedule' | 'scheduled' | 'done' | 'dismissed';
}

export interface SilentApplicationInput {
  readonly applicationId: string;
  readonly companyId: string;
  readonly companyName: string;
  readonly jobTitle: string;
  readonly submittedAt: Date;
  /** Only a submitted or acknowledged application is silent; any later state has its own path. */
  readonly state: string;
  /** A check-in was already drafted for this application. */
  readonly followedUp: boolean;
}

export type FollowUpKind = 'thank_you' | 'check_in';

export interface FollowUpTarget {
  readonly kind: FollowUpKind;
  /** The interview item or the application the note is about. */
  readonly subjectId: string;
  readonly companyId: string;
  readonly companyName: string;
  readonly jobTitle: string;
  /** The interview time or the day the application was submitted. */
  readonly anchor: Date;
}

const DAY_MS = 86_400_000;

export function selectFollowUps(
  interviews: readonly InterviewInput[],
  applications: readonly SilentApplicationInput[],
  now: Date,
): FollowUpTarget[] {
  const thanks: FollowUpTarget[] = [];
  for (const i of interviews) {
    if (i.status !== 'scheduled' || i.scheduledAt === null || i.thankYouSentAt !== null) continue;
    const ago = (now.getTime() - i.scheduledAt.getTime()) / DAY_MS;
    if (ago < 0 || ago > THANK_YOU_WINDOW_DAYS) continue;
    thanks.push({
      kind: 'thank_you',
      subjectId: i.itemId,
      companyId: i.companyId,
      companyName: i.companyName,
      jobTitle: i.jobTitle,
      anchor: i.scheduledAt,
    });
  }
  thanks.sort(
    (a, b) => b.anchor.getTime() - a.anchor.getTime() || a.subjectId.localeCompare(b.subjectId),
  );
  const checks: FollowUpTarget[] = [];
  for (const a of applications) {
    if ((a.state !== 'submitted' && a.state !== 'acknowledged') || a.followedUp) continue;
    const ago = (now.getTime() - a.submittedAt.getTime()) / DAY_MS;
    if (ago < CHECK_IN_MIN_DAYS || ago > CHECK_IN_MAX_DAYS) continue;
    checks.push({
      kind: 'check_in',
      subjectId: a.applicationId,
      companyId: a.companyId,
      companyName: a.companyName,
      jobTitle: a.jobTitle,
      anchor: a.submittedAt,
    });
  }
  checks.sort(
    (a, b) => a.anchor.getTime() - b.anchor.getTime() || a.subjectId.localeCompare(b.subjectId),
  );
  return [...thanks, ...checks].slice(0, MAX_FOLLOW_UPS);
}
