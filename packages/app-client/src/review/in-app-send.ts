/**
 * Sending an application to a job an employer wrote in the app (T-969 part 4, D5). The review screen
 * offers Send in place of Approve, with every certifying statement of the form in full beside it, and
 * one press approves and sends. Shared by web and the phone, so both refuse in the same words.
 */
import { ApiError, applicationsSend, callRoute } from '@autopilot/contracts';
import type { Call } from '../call.js';
import type { Outcome } from '../outcome.js';

/** What the API says about a job an employer wrote in the app. */
export interface InAppJob {
  readonly formVersionId: string | null;
  readonly takingApplications: boolean;
  readonly certifications: readonly string[];
}

/** What the screen shows around Send; null in the view when the job is on another system. */
export interface InAppSendView {
  /** The form version on screen; `applications.send` names it. Null while the job has no form. */
  readonly formVersionId: string | null;
  /** The statements the person agrees to by pressing Send, word for word. */
  readonly certifications: readonly string[];
  /** The application still waits for the person: Send is offered. */
  readonly waiting: boolean;
  /** Why Send is off, in plain words; null when it is on. */
  readonly blocker: string | null;
}

export const SEND_CLOSED =
  'This job is not taking applications right now. You can keep the draft or skip it.';

const WAITING: ReadonlySet<string> = new Set(['awaiting_review', 'needs_you']);

export function inAppSendView(
  data: { readonly inApp?: InAppJob | null | undefined; readonly state?: string },
  approveBlocker: string | null,
): InAppSendView | null {
  if (data.inApp == null) return null;
  const { formVersionId, takingApplications, certifications } = data.inApp;
  const open = takingApplications && formVersionId !== null;
  return {
    formVersionId,
    certifications,
    waiting: data.state === undefined || WAITING.has(data.state),
    blocker: open ? approveBlocker : SEND_CLOSED,
  };
}

/** Every reason the person can read; a code the screen has no words for is `not_sent`. */
export const SEND_REFUSAL_TEXT = {
  draft_changed: 'This draft changed since you opened it. Reload the page and look again.',
  form_changed:
    'The company changed its form since you opened this. Reload the page and look again.',
  needs_you_open: 'Answer the questions marked "Needs you" first.',
  answers_missing: 'The form has a required question without an answer. Answer it first.',
  cover_template_pending: 'Approve your first cover letter for this profile first.',
  employer_confirm_needed:
    'This job may be at your current employer. Confirm that you want to send it, then try again.',
  closed: 'This job is not taking applications any more.',
  already_applied: 'You already applied to this role.',
  resume_not_rendered:
    'Your resume could not be made into a file. Edit any line that is very long and try again.',
  no_name: 'Add your name to your profile first, so the company knows who applied.',
  state: 'This application has already moved on. Reload the page to see where it is.',
  busy: 'Too many applications are being sent just now. Wait a minute and try again.',
  not_sent: 'This application could not be sent.',
} as const;
type SendRefusal = keyof typeof SEND_REFUSAL_TEXT;

export type InAppSendOutcome =
  | { readonly ok: true; readonly sentAt: string }
  | { readonly ok: false; readonly kind: SendRefusal };

const KIND: Readonly<Record<string, SendRefusal>> = {
  draft_changed: 'draft_changed',
  changed_meanwhile: 'draft_changed',
  form_changed: 'form_changed',
  needs_you_open: 'needs_you_open',
  answers_missing: 'answers_missing',
  cover_template_pending: 'cover_template_pending',
  employer_confirm_needed: 'employer_confirm_needed',
  job_not_listed: 'closed',
  org_not_verified: 'closed',
  already_applied: 'already_applied',
  already_delivered: 'already_applied',
  resume_not_rendered: 'resume_not_rendered',
  no_name: 'no_name',
};

/** The route's own refusals; null for a failure that says nothing about whether it was sent. */
export function sendRefusalOf(err: unknown): SendRefusal | null {
  if (!(err instanceof ApiError)) return null;
  const { code, details = [] } = err.body.error;
  if (code === 'rate_limited') return 'busy';
  if (code !== 'conflict') return null;
  const first = details[0];
  if (first === undefined) return 'not_sent';
  if (Object.hasOwn(KIND, first.code)) return KIND[first.code] ?? 'not_sent';
  return first.path === 'state' ? 'state' : 'not_sent';
}

export interface InAppSendPress {
  readonly applicationId: string;
  /** The draft and form versions that were on screen: anything newer is refused. */
  readonly draftVersion: number;
  readonly formVersionId: string;
  /** One uuid per press; a retry with it answers the first send. */
  readonly clientKey: string;
  /** The same press approves the profile's first cover letter as its template (T-745). */
  readonly withCoverTemplate: boolean;
  /** The person ticked that they know this may be their current employer (T-998 AC 9). */
  readonly confirmEmployer: boolean;
}

/** Approves and sends. A failure with no answer from the route stays the call's own failure. */
export function sendReview(call: Call, press: InAppSendPress): Promise<Outcome<InAppSendOutcome>> {
  return call(async (opts): Promise<InAppSendOutcome> => {
    try {
      const sent = await callRoute(
        applicationsSend,
        {
          params: { applicationId: press.applicationId },
          body: {
            clientKey: press.clientKey,
            draftVersion: press.draftVersion,
            formVersionId: press.formVersionId,
            ...(press.withCoverTemplate ? { approveCoverTemplate: true } : {}),
            ...(press.confirmEmployer ? { confirmEmployer: true } : {}),
          },
        },
        opts,
      );
      return { ok: true, sentAt: sent.sentAt };
    } catch (err) {
      const kind = sendRefusalOf(err);
      if (kind === null) throw err;
      return { ok: false, kind };
    }
  });
}

export function sendRefusalText(kind: SendRefusal): string {
  return kind === 'already_applied' || kind === 'state'
    ? SEND_REFUSAL_TEXT[kind]
    : `${SEND_REFUSAL_TEXT[kind]} Nothing was sent.`;
}

export const SENT = 'Sent to the company.';
export const SEND_MOVED_ON = 'This application is not waiting for your review any more.';
/** The answer never arrived: it may have gone out, so the screen never says that nothing happened. */
export const SEND_UNKNOWN =
  'We could not confirm that this was sent. Reload the page to see where it is before you try again.';
/** What Send does, above the button. */
export const sendNote = (company: string): string =>
  `This goes straight to ${company === '' ? 'the company' : company} in Autopilot. They get your resume and the answers on this page. You can take it back later.`;
export const CERTIFY_HEADING = 'By pressing Send you confirm';
