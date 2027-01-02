/**
 * Words and groupings for the Jobs feed (T-312, docs/plan/07_UX_SPEC.md section 2). Pure. Lane
 * reasons are closed codes from the lane policy (T-310); every code has a plain sentence here and
 * an unknown code falls back to a neutral line rather than showing the code. Nothing here shows a
 * trace id or an API message.
 */
import {
  POSTING_REPORT_NOTE_MAX,
  POSTING_REPORT_REASONS,
  QUEUE_SKIP_REASONS,
  type PostingReportReason,
  type QueueItem,
  type QueueSkipReason,
  type SendHow,
} from '@autopilot/contracts';

export const LANES = ['auto', 'one_tap', 'manual'] as const;
export type FeedLane = (typeof LANES)[number];

export const LANE_LABEL: Record<FeedLane, string> = {
  auto: 'Auto',
  one_tap: 'One-tap',
  manual: 'Manual',
};

export const LANE_BLURB: Record<FeedLane, string> = {
  auto: 'We submit these for you once the checks pass.',
  one_tap: 'We prepare these and you approve each one.',
  manual: 'You apply to these yourself, with our prepared answers.',
};

export const REASON_TEXT: Record<string, string> = {
  policy_input_invalid: 'We could not check this application safely.',
  account_required: 'The site needs you to create an account or sign in.',
  person_sends: 'On this site you send the application yourself.',
  ats_manual_only: 'This kind of application is done by hand.',
  ats_unsupported: 'We cannot fill this application form yet.',
  assessment_required: 'The application includes an assessment.',
  form_unknown: 'We could not read this application form.',
  unknown_required_fields: 'The form has required fields we cannot answer yet.',
  risky_unanswered: 'A question that can change how you are judged has no answer yet.',
  profile_manual: 'This profile is set to apply by hand.',
  knockout_unanswered: 'A question that could end the application has no answer yet.',
  profile_one_tap: 'This profile asks you to review before submitting.',
  auto_unavailable: 'Automatic submission is not available yet.',
  auto_not_confirmed: 'Turn on Auto for this profile to skip review.',
  company_unconfirmed: 'You added this page and we have not confirmed it belongs to this company.',
  ats_not_auto: 'Auto works only on Greenhouse, Lever and Ashby.',
  form_not_checked: 'We have not checked this form yet.',
  mapping_unconfirmed: 'We have not confirmed how your answers fit this form.',
  low_confidence: 'We are not sure enough about every answer.',
  recent_challenge: 'This site recently asked for a check only you can do.',
  auto_cap_reached: 'Today’s Auto limit is reached.',
  fit_unscored: 'This job has no fit score yet.',
  fit_below_threshold: 'The fit is below your threshold for Auto.',
  // Lane policy v2 (T-956): the codes stored on a match since `lane-v2`.
  terms_bar_automation: 'This site’s terms do not allow automated applications.',
  draft_not_checked: 'The draft has not passed its checks yet.',
  duplicate_applied: 'You already applied to this role in another posting.',
  scam_flag: 'This posting looks unsafe.',
  company_excluded: 'You asked us never to apply to this company.',
  // T-998: the current employer. No name here: the text is shown on lists that others may see.
  employer_unanswered: 'Tell us who you work for now before we apply for you.',
  employer_never: 'You asked us never to apply to your current employer.',
  employer_uncertain: 'This may be your current employer, so it waits for you to check.',
  job_closed: 'The job has closed.',
  weak_match: 'The fit is below the minimum you set, so we do not add it for you.',
  fit_pending: 'This job has no fit score yet.',
  daily_limit: 'Today’s limit is reached. It goes out tomorrow if the job is still open.',
  knockout: 'A question that could end the application has no answer yet.',
  confirm_mapping: 'We ask you once what a question on the form means.',
  new_question: 'The form has a question we ask you once.',
  risky_answer: 'A question that can change how you are judged needs your saved answer.',
  terms_need_person: 'This site’s terms need you to send it yourself.',
  interactive_check: 'This site recently asked for a check only you can do.',
  certification_question: 'The form asks you to certify this application.',
  company_blocked: 'You hide your profile from this company.',
  org_new: 'This employer joined recently, so you send to it yourself for now.',
  review_chosen: 'You chose to review applications before they are sent.',
  not_in_approval: 'This is outside what you approved for automatic sending.',
  system_not_open: 'Automatic sending is not open for this site yet.',
};

export function reasonText(code: string): string {
  return Object.hasOwn(REASON_TEXT, code) ? (REASON_TEXT[code] ?? '') : 'Needs a closer look.';
}

/** T-894 D5: the one line on a card whose page nobody confirmed; null for every other job. */
export function companyLine(job: Pick<QueueItem, 'company' | 'companyConfirmed'>): string | null {
  if (job.companyConfirmed) return null;
  return `You added this page. We have not confirmed that it belongs to ${job.company ?? 'this company'}.`;
}

/**
 * How a job gets sent, in one sentence (T-962 AC 3). The server reads it now from lane policy v2 for
 * this person and hiring system (`sendHow`); this only words it. "I can send this one for you" is
 * shown only when the server says a send is what would happen now.
 */
export const SEND_SENTENCE: Record<SendHow, string> = {
  send_for_you: 'I can send this one for you.',
  fill_you_submit: 'I fill it in, you press Submit.',
  fill_steps:
    'I fill in each step on the employer’s site, you send it. It may ask you to make an account.',
  cannot_fill: 'I cannot fill in this site. You type it, with your answers ready to copy.',
};

export const sendSentence = (item: Pick<QueueItem, 'sendHow'>): string =>
  SEND_SENTENCE[item.sendHow];

/** Why Auto is not offered, for the lane line on the card. Auto items carry no reasons. */
export function laneLine(item: Pick<QueueItem, 'lane' | 'laneReasons'>): string {
  if (item.lane === 'auto' && item.laneReasons.length === 0) {
    return 'Auto: every check passed, so we can submit this for you.';
  }
  const label = LANE_LABEL[item.lane];
  return item.laneReasons.length === 0
    ? `${label}.`
    : `${label}: ${item.laneReasons.map(reasonText).join(' ')}`;
}

/**
 * T-821: a posting is shown as soon as its board's list is stored; its application form is read
 * afterwards. Until then the job cannot be added, and the card says why. Null when it can.
 */
export function formLine(item: Pick<QueueItem, 'formState'>): string | null {
  if (item.formState === 'reading') return 'We are still reading this job’s application form.';
  if (item.formState === 'gone') return 'This job may have closed.';
  return null;
}

/** The job can be added to the user's applications: its form is read, or its page is used. */
export function canAdd(item: Pick<QueueItem, 'formState'>): boolean {
  return formLine(item) === null;
}

export type GhostLevel = 'none' | 'watch' | 'high';

/** Badge level from the T-307 score. Null (not scored yet) shows no badge. */
export function ghostLevel(score: number | null): GhostLevel {
  if (score === null || score < 0.4) return 'none';
  return score >= 0.7 ? 'high' : 'watch';
}

export const GHOST_TEXT: Record<Exclude<GhostLevel, 'none'>, string> = {
  watch: 'Might be stale',
  high: 'Likely not hiring',
};

export const GHOST_REASON_TEXT: Record<string, string> = {
  age_45d: 'posted over 45 days ago',
  age_90d: 'posted over 90 days ago',
  age_180d: 'posted over 180 days ago',
  reposted: 'posted again before',
  reposted_often: 'posted again several times',
  thin_description: 'very short description',
  untrusted_apply_url: 'apply link goes outside the company and its job board',
  reported: 'reported by other people',
};

export function ghostDetail(reasons: readonly string[]): string {
  const parts = reasons.flatMap((r) =>
    Object.hasOwn(GHOST_REASON_TEXT, r) ? [GHOST_REASON_TEXT[r] ?? ''] : [],
  );
  return parts.join(', ');
}

export const KNOCKOUT_TEXT: Record<QueueItem['knockouts'][number]['kind'], string> = {
  citizenship: 'Requires citizenship or a specific work authorization',
  clearance: 'Requires a security clearance',
  licence: 'Requires a licence or certification',
  on_site: 'Requires working on site',
  no_sponsorship: 'Does not sponsor visas',
  other: 'Has a requirement worth checking',
};

/** One line per requirement the posting states, for the user to check before applying. */
export function knockoutLines(item: Pick<QueueItem, 'knockouts'>): string[] {
  return item.knockouts.map((k) =>
    k.detail === null || k.detail.trim() === ''
      ? KNOCKOUT_TEXT[k.kind]
      : `${KNOCKOUT_TEXT[k.kind]}: ${k.detail.trim()}`,
  );
}

export { ageText } from './feed.js';

export const SKIP_LABEL: Record<QueueSkipReason, string> = {
  not_interested: 'Not interested',
  wrong_level: 'Wrong level',
  wrong_location: 'Wrong location',
  pay_too_low: 'Pay too low',
  company: 'Not this company',
  already_applied: 'Already applied',
  other: 'Other reason',
};

export const SKIP_OPTIONS = QUEUE_SKIP_REASONS.map((value) => ({
  value,
  label: SKIP_LABEL[value],
}));

/** The reasons a user can give when reporting a posting (CO-16), in the order shown. */
export const REPORT_LABEL: Record<PostingReportReason, string> = {
  scam: 'It looks like a scam',
  fake_company: 'The company looks fake',
  asks_for_payment: 'It asks me to pay',
  other: 'Something else',
};

export const REPORT_OPTIONS = POSTING_REPORT_REASONS.map((value) => ({
  value,
  label: REPORT_LABEL[value],
}));

export { POSTING_REPORT_NOTE_MAX };

export function parseReportReason(v: unknown): PostingReportReason | undefined {
  return POSTING_REPORT_REASONS.find((r) => r === v);
}

/** The optional note: trimmed, at most 500 characters, undefined when empty. null when too long. */
export function parseReportNote(v: unknown): string | undefined | null {
  if (typeof v !== 'string') return undefined;
  const note = v.trim();
  if (note === '') return undefined;
  // Same count as the API's schema (UTF-16 units), so a note the form accepts is never refused.
  return note.length > POSTING_REPORT_NOTE_MAX ? null : note;
}

export function parseSkipReason(v: unknown): QueueSkipReason | undefined {
  return QUEUE_SKIP_REASONS.find((r) => r === v);
}

export function parseLane(v: unknown): FeedLane {
  return LANES.find((l) => l === v) ?? 'one_tap';
}

export function splitByLane(items: readonly QueueItem[]): Record<FeedLane, QueueItem[]> {
  const out: Record<FeedLane, QueueItem[]> = { auto: [], one_tap: [], manual: [] };
  for (const i of items) out[i.lane].push(i);
  return out;
}

export const FAILURE_TEXT = {
  signed_out: 'Your session has ended. Sign in again.',
  invalid: 'That could not be done. Check it and try again.',
  not_found: 'That job is no longer in your feed.',
  limit_reached: 'You have reached your application limit for now.',
  unavailable: 'Something went wrong on our side. Try again in a moment.',
  step_up_required: 'Something went wrong on our side. Try again in a moment.',
  enroll_factor: 'Something went wrong on our side. Try again in a moment.',
} as const;

export const NOTICE_TEXT: Record<string, string> = {
  queued: 'Added to your applications.',
  skipped: 'Skipped. We use your reason to tune what we show.',
};
