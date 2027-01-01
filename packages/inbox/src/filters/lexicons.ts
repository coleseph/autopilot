/**
 * Maintained lists behind the Gmail filter generator (T-501). Review quarterly; additions need a test.
 * Sender domains match the domain and its subdomains in Gmail's `from:` operator.
 */
export const ATS_SENDER_DOMAINS: readonly string[] = [
  'greenhouse-mail.io',
  'greenhouse.io',
  'hire.lever.co',
  'lever.co',
  'ashbyhq.com',
  'smartrecruiters.com',
  'workable.com',
  'recruitee.com',
  'jobvite.com',
  'icims.com',
  'teamtailor.com',
  'breezy.hr',
  'bamboohr.com',
];

/**
 * Words that mark mail the user must see: interviews, assessments, scheduling and offers. No phrase
 * in the skip-inbox (rejection) filter may contain one of these, enforced by `validateFilterConfig`.
 */
export const PROTECTED_TERMS: readonly string[] = [
  'interview',
  'assessment',
  'schedule',
  'scheduling',
  'availability',
  'offer',
  'next step',
  'next steps',
  'challenge',
  'take-home',
  'phone screen',
  'technical screen',
  'call with',
  'invite',
  'congratulations',
  'pleased',
  'verification',
  'verify',
  'code',
  'password',
];

/** Specific closing-the-loop phrases only. Broad openers such as "after careful consideration" also begin offers, so they are excluded. */
export const REJECTION_PHRASES: readonly string[] = [
  'we have decided not to move forward',
  'decided to move forward with other candidates',
  'not moving forward with your application',
  'will not be moving forward',
  'we will not be proceeding',
  'we regret to inform you',
  'position has been filled',
  'not been selected',
  'no longer being considered',
  'chosen to pursue other candidates',
];

/**
 * Mail that also asks to talk or meet stays in the inbox (T-1017 AC 4): "we decided not to move forward, but
 * another team would like to talk" must never be filed away. Words and short phrases only; the rejection
 * filter drops any message that holds one. On the labelled set this keeps 0 of 225 interview and
 * assessment messages out of the inbox (it was 9) and still files 54 of the 72 rejections.
 */
export const REJECTION_EXCLUDES: readonly string[] = [
  'talk',
  'connect',
  'meet',
  'chat',
  'call',
  'different team',
  'another team',
  'other team',
  'would like to',
  'calendly',
];
