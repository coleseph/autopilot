/**
 * Notification kinds, channels and content (T-509).
 *
 * Content is built only from ids and enums (the outbox payloads carry nothing
 * else), so an email or push body can never contain an S2/S3 value: there is
 * no free text to leak. Bodies point at the app (`/applications/<id>`) instead of
 * naming the company, role or any answer. T-005 S1.
 */
import {
  type SendSystem,
  DEVICE_BROWSER_NAMES,
  DEVICE_OS_NAMES,
  type ApplicationState,
  type DeviceBrowser,
  type DeviceOs,
  type TransitionReason,
} from '@autopilot/contracts';

export const CHANNELS = ['email', 'push'] as const;
export type Channel = (typeof CHANNELS)[number];

export const KINDS = [
  'needs_you',
  'interview',
  'status_change',
  'digest',
  'export_ready',
  'billing_blocked',
  'ready_on_computer',
  'new_matches',
  'new_sign_in',
  'send_route_paused',
  'visibility_ending',
  'employer_unverified',
  'event_reminder',
] as const;
export type Kind = (typeof KINDS)[number];

/**
 * Account notices (a data export the user asked for, a billing block). They are not in the user's
 * preferences: email always goes to the verified account address, push never.
 */
export const ACCOUNT_KINDS: ReadonlySet<Kind> = new Set<Kind>([
  'export_ready',
  'billing_blocked',
  'new_sign_in',
  'send_route_paused',
  'visibility_ending',
  'employer_unverified',
  'event_reminder',
]);

/** Urgent kinds are delivered during quiet hours; the rest wait until quiet hours end. */
export const URGENT_KINDS: ReadonlySet<Kind> = new Set<Kind>(['interview', 'new_sign_in']);

export const INTERVIEW_STATES: ReadonlySet<ApplicationState> = new Set<ApplicationState>([
  'interview_requested',
  'interviewing',
]);

/** States whose entry is worth a status notification (everything else is noise; see the digest). */
export const NOTIFY_STATES: ReadonlySet<ApplicationState> = new Set<ApplicationState>([
  'submitted',
  'failed_final',
  'acknowledged',
  'assessment',
  'rejected',
  'offer',
  'ghosted',
]);

const STATE_PHRASE: Partial<Record<ApplicationState, string>> = {
  submitted: 'was submitted',
  failed_final: 'could not be submitted',
  acknowledged: 'was acknowledged by the employer',
  assessment: 'has an assessment waiting',
  interview_requested: 'has an interview request',
  interviewing: 'moved to interviewing',
  rejected: 'was closed by the employer',
  offer: 'has an offer',
  ghosted: 'has had no response for a while',
};

const REASON_PHRASE: Record<TransitionReason, string> = {
  user_action: 'is waiting on you',
  lane_policy: 'needs your review before it goes out',
  captcha_or_login_wall: 'needs you to finish a verification or sign-in step on the employer site',
  unmapped_required_field: 'has a form field Autopilot could not fill',
  missing_answer: 'needs an answer from you',
  knockout_question: 'has a screening question that needs your decision',
  ats_error: 'hit an error on the employer site',
  network_error: 'could not reach the employer site',
  retries_exhausted: 'ran out of retries',
  email_signal: 'has a new email that needs your attention',
  no_response_timeout: 'is waiting on you',
  job_closed: 'is for a job that was closed',
  extension_observed: 'was marked submitted from your browser',
  // T-754: never raises needs-you; the phrase keeps the map total.
  site_confirmed: 'was sent by you, and the site confirmed it',
  user_reported: 'was marked sent by you',
  outcome_unknown: 'may have been submitted: check your email for a confirmation',
  submit_interrupted:
    'may already have been submitted before a check interrupted it: look for a confirmation email before you send it again',
  // T-708 skip and revise reasons never raise needs-you; the phrases keep the map total.
  skip_not_a_fit: 'was skipped',
  skip_location: 'was skipped',
  skip_compensation: 'was skipped',
  skip_company: 'was skipped',
  skip_already_applied: 'was skipped',
  skip_other: 'was skipped',
  draft_edited: 'changed after you approved it and needs your approval again',
  answers_changed: 'changed after you approved it and needs your approval again',
  draft_failed: 'could not be drafted without your help',
  send_approval_withdrawn: 'needs your review before it goes out',
  // T-956 system skips and deferrals never raise needs-you either; the phrases keep the map total.
  weak_match: 'was skipped',
  company_excluded: 'was skipped',
  duplicate_applied: 'was skipped',
  scam_flag: 'was skipped',
  daily_limit: 'will be sent on a later day',
  answers_needed: 'has questions only you can answer: we ask each one once',
  send_route_closed: 'needs one click to send: automatic sending is paused on this site',
};

export interface NotificationContent {
  readonly kind: Kind;
  readonly title: string;
  readonly body: string;
  /** App-relative link, never an employer URL. */
  readonly link: string;
}

export function needsYouContent(
  applicationId: string,
  reason: TransitionReason,
): NotificationContent {
  const phrase = REASON_PHRASE[reason];
  return {
    kind: 'needs_you',
    title: 'An application needs you',
    body: `An application ${phrase}. Open Autopilot to continue.`,
    link: `/applications/${applicationId}`,
  };
}

export function statusContent(
  applicationId: string,
  toState: ApplicationState,
  emailEventId?: string,
): NotificationContent {
  const interview = INTERVIEW_STATES.has(toState);
  const phrase = STATE_PHRASE[toState] ?? 'changed status';
  if (emailEventId !== undefined)
    // T-728 condition 2: a move an employer email made always says so, with its undo.
    return {
      kind: interview ? 'interview' : 'status_change',
      title: interview ? 'Interview update' : 'Application update',
      body: `An application ${phrase}, going by an email from the employer. If that is wrong, undo it from Inbox within 30 days.`,
      link: '/inbox',
    };
  return {
    kind: interview ? 'interview' : 'status_change',
    title: interview ? 'Interview update' : 'Application update',
    body: `An application ${phrase}. Open Autopilot for details.`,
    link: `/applications/${applicationId}`,
  };
}

export function digestContent(counts: Readonly<Record<string, number>>): NotificationContent {
  const lines = Object.entries(counts)
    .filter(([, n]) => n > 0)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([state, n]) => `${state.replaceAll('_', ' ')}: ${String(n)}`);
  return {
    kind: 'digest',
    title: 'Your daily Autopilot digest',
    body: lines.length === 0 ? 'Nothing changed since your last digest.' : lines.join('\n'),
    link: '/today',
  };
}

/**
 * T-210: the export is ready. No download link and no expiry date (AB-15): the user signs in and
 * steps up to download, so a forwarded or leaked email gives nothing away.
 */
export function exportReadyContent(): NotificationContent {
  return {
    kind: 'export_ready',
    title: 'Your Autopilot data export is ready',
    body: 'The data export you requested is ready. Sign in to Autopilot and open Privacy settings to download it. If you did not request it, change your password and contact support.',
    link: '/settings/privacy',
  };
}

const SIGN_IN_ADVICE =
  'If this was you, there is nothing to do. If not, open Security settings to sign out that session and turn on a passkey. Autopilot will never ask for your password or a code by email.';

const PHONE_ADVICE =
  'If this was you, there is nothing to do. If not, open Security settings to remove that phone and turn on a passkey. Autopilot will never ask for your password or a code by email.';

const othersPhrase = (others: number): string =>
  others === 0 ? '' : ` (and ${String(others)} other new ${others === 1 ? 'sign-in' : 'sign-ins'})`;

/**
 * T-510 CO-21 (docs/design/T-510-new-device.md D4): a sign-in from a browser this account has not
 * used before. Enums and a count only: no IP, location, session id or token, so a forwarded email
 * gives nothing away. The link is app-relative; the sender prefixes the configured web origin.
 */
export function newSignInContent(
  browser: DeviceBrowser,
  os: DeviceOs,
  others: number,
): NotificationContent {
  return {
    kind: 'new_sign_in',
    title: 'New sign-in to your Autopilot account',
    body: `New sign-in to your Autopilot account. Someone signed in on ${DEVICE_BROWSER_NAMES[browser]} on ${DEVICE_OS_NAMES[os]}${othersPhrase(others)}. ${SIGN_IN_ADVICE}`,
    link: '/settings/security',
  };
}

/**
 * T-901 part 3: a phone was paired (section 2.2). Same kind and channel as a new browser sign-in;
 * no device label or install detail, only that it was a phone.
 */
export function newPhoneContent(): NotificationContent {
  return {
    kind: 'new_sign_in',
    title: 'A phone was connected to your Autopilot account',
    body: `A phone was connected to your Autopilot account. ${PHONE_ADVICE}`,
    link: '/settings/security',
  };
}

/** Where the sends went, as the sentence of the notice says it. */
const SEND_TARGET: Readonly<Record<SendSystem, string>> = {
  greenhouse: 'to job sites run on Greenhouse',
  lever: 'to job sites run on Lever',
  ashby: 'to job sites run on Ashby',
  autopilot: 'to companies that hire on Autopilot',
};

/**
 * T-959 D9: automatic sending on one hiring system was paused, so the user's queued sends there went
 * back to one click. A count and the system's name only: no job, company or answer.
 */
export function sendRoutePausedContent(ats: SendSystem, count: number): NotificationContent {
  const what = count === 1 ? '1 application' : `${String(count)} applications`;
  return {
    kind: 'send_route_paused',
    title: 'Automatic sending is paused',
    body: `Automatic sending ${SEND_TARGET[ats]} is paused while we check its results. ${what} that were queued to send now need one click from you.`,
    link: '/applications',
  };
}

/**
 * T-969 AC 7: the organisation is no longer verified, so it can open nothing it received until it is.
 * The body does not name it: the notice can be read on a lock screen or in a forwarded email.
 */
export function employerUnverifiedContent(
  applicationId: string,
  count: number,
): NotificationContent {
  const what = count === 1 ? 'the application' : `the ${String(count)} applications`;
  return {
    kind: 'employer_unverified',
    title: 'A company you applied to is no longer verified',
    body: `We can no longer confirm that a company you applied to controls its website. Until it passes our check again, it takes no new applications and cannot open ${what} you sent it. You do not have to do anything. You can also withdraw.`,
    link: count === 1 ? `/applications/${applicationId}` : '/applications',
  };
}

/** D6: the notices the hourly cap held back, reported together when the window ends. */
export function newSignInSummaryContent(count: number): NotificationContent {
  const what = count === 1 ? 'a new browser' : `${String(count)} new browsers`;
  return {
    kind: 'new_sign_in',
    title: 'New sign-ins to your Autopilot account',
    body: `New sign-ins to your Autopilot account. Someone signed in from ${what} in the last hour. ${SIGN_IN_ADVICE}`,
    link: '/settings/security',
  };
}

/**
 * T-732 §6: approved applications wait on the user's computer. A count only: no job title, company
 * or answer, so a lock screen or a forwarded email shows nothing about the jobs.
 */
export function readyOnComputerContent(count: number): NotificationContent {
  const what = count === 1 ? '1 application is' : `${String(count)} applications are`;
  return {
    kind: 'ready_on_computer',
    title: 'Ready to submit on your computer',
    body: `${what} ready to submit on your computer. Open Autopilot in Chrome there to send them.`,
    link: '/applications',
  };
}

/**
 * T-963: new jobs matched the person's saved searches. A count only: no search name, filter, job
 * title or company, so a lock screen or a forwarded email shows nothing about what they look for.
 */
export function newMatchesContent(count: number): NotificationContent {
  const what = count === 1 ? '1 new job matches' : `${String(count)} new jobs match`;
  return {
    kind: 'new_matches',
    title: 'New jobs for your saved searches',
    body: `${what} your saved searches. Open Autopilot to look.`,
    link: '/jobs',
  };
}

/**
 * T-508 (S1, AB-06): the subscription was cancelled and refunded because its card already pays for
 * another Autopilot account. It names no card and no other account. Support can lift the block for
 * a legitimate case (docs/runbooks/billing.md).
 */
export function billingBlockedContent(): NotificationContent {
  return {
    kind: 'billing_blocked',
    title: 'Your Autopilot subscription was cancelled and refunded',
    body: 'The card used for your subscription already pays for another Autopilot account, and each card can pay for one account. We cancelled the new subscription and refunded the charge. You are on the free plan. If this is a mistake, contact support from Billing settings and we will review it.',
    link: '/settings/billing',
  };
}

/**
 * T-975 D5: employers can find the candidate for a few more days. The step and nothing else: no
 * fact of the card, no company. One tap on the settings page renews it.
 */
export function visibilityEndingContent(step: number): NotificationContent {
  if (step >= 3)
    return {
      kind: 'visibility_ending',
      title: 'Employers can no longer find you',
      body: 'Your visibility to employers ended and your profile is no longer shown. You can turn it on again in settings.',
      link: '/settings',
    };
  return {
    kind: 'visibility_ending',
    title:
      step === 1
        ? 'Employers can find you for 7 more days'
        : 'Employers can find you for 1 more day',
    body: 'Your profile stops showing to employers soon. Renew it in settings if you want to stay visible. Nothing renews by itself.',
    link: '/settings',
  };
}

/**
 * T-837 part 2e: an event the person registered for starts soon. The kind of reminder and a link to
 * the event page; no title, no company, no person's name.
 */
export function eventReminderContent(
  kind: 'week' | 'day' | 'hour',
  eventId: string,
): NotificationContent {
  const when = { week: 'in a week', day: 'tomorrow', hour: 'in an hour' }[kind];
  return {
    kind: 'event_reminder',
    title: `Your event starts ${when}`,
    body: 'Open the event page for the schedule, your booked times and the link to join. Cancel your registration there to stop these reminders.',
    link: `/events/${eventId}`,
  };
}
