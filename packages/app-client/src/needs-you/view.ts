/**
 * Words for the needs-you queue (T-410, doc 07 Today), moved from apps/web/src/lib/needs-you-view.ts (T-905). Reason codes are closed sets from T-404 and
 * the application state machine; anything new falls back to a neutral line instead of showing a code.
 */
import type { NeedsYouItem, NeedsYouOutcome } from '@autopilot/contracts';

const REASONS: Record<string, string> = {
  unknown_question: 'This is a question we have not seen before, so it needs your answer.',
  per_company: 'This question is about this company, so it needs your own words each time.',
  option_unmapped: 'None of the choices on the form matched your saved answer.',
  risky_unconfirmed: 'This answer can change how your application is judged, so we ask you first.',
  not_composable: 'We could not work this answer out from your profile.',
  compose_failed:
    'Our draft did not pass the check against your experience. Start from the suggestion or write your own.',
  missing_answer: 'The application is waiting for an answer from you.',
  unmapped_required_field: 'The form has a required field we could not fill.',
  knockout_question: 'This question can end the application, so we ask you first.',
  captcha_or_login_wall:
    'The site asked for a check that only you can do. Open the application, finish that step, then mark it done.',
  // T-409 and T-957: an automatic send that was not confirmed. None of these is tried again.
  outcome_unknown:
    'Check this one: it may have been sent, but the site did not confirm it. Look for a confirmation email before you send it again.',
  submit_interrupted:
    'It may already have been sent before the site asked for a check. Look for a confirmation email before you send it again.',
  send_not_clicked:
    'The page changed at the last moment, so nothing was sent. Open the application and send it yourself.',
  send_rejected:
    'The site showed an error when we sent this. Open the application, correct it and send it yourself.',
  // Draft reasons (contracts DRAFT_ITEM_REASONS): marking the item done starts a new draft.
  application_not_found:
    'We could not find this application. Mark it done to try again, or withdraw it.',
  no_job: 'This application has no job posting attached, so no draft could be written.',
  job_not_found: 'The job posting is no longer available, so no draft could be written.',
  no_citable_facts:
    'Your experience bank has no verified facts yet. Verify a few facts, then mark this done to draft again.',
  model_refused: 'Our writer declined this posting. Mark it done to try again, or withdraw it.',
  over_budget:
    'You have reached your drafting allowance for now. Mark this done later to draft again.',
  model_failed: 'Our writer could not produce a draft this time. Mark it done to try again.',
  delivery_failed:
    'We could not start drafting this application. Nothing was sent. Mark it done to try again.',
  preparation_failed:
    'We could not prepare this application. Nothing was sent. Mark it done to try again.',
  form_being_read:
    'We are still reading this job’s application form, so no draft could be written yet. Nothing was sent. Mark this done to try again.',
  ai_consent_required:
    'Drafting sends your verified facts to an AI provider, and you have not agreed to that. Nothing was sent. Agree to it, then mark this done to draft again.',
};

export function reasonText(reason: string): string {
  return Object.hasOwn(REASONS, reason) ? (REASONS[reason] ?? '') : 'This needs your input.';
}

export function itemHeading(item: NeedsYouItem): string {
  if (item.job === null) return 'Application';
  return item.job.company === null ? item.job.title : `${item.job.title} at ${item.job.company}`;
}

export const OUTCOME_TEXT: Record<NeedsYouOutcome, string> = {
  resumed: 'Thanks. The application is moving again.',
  resuming: 'Thanks. The application will continue in a moment.',
  waiting: 'Saved. This application still has other questions for you.',
  withdrawn: 'The application was withdrawn.',
  none: 'Saved.',
};

export const RESOLVE_FAILURE_TEXT = {
  signed_out: 'Your session has ended. Sign in again.',
  invalid: 'That answer could not be used. Check it and try again.',
  not_found: 'That item is no longer open.',
  limit_reached: 'That item was already answered.',
  unavailable: 'Something went wrong on our side. Try again in a moment.',
  step_up_required: 'Something went wrong on our side. Try again in a moment.',
  enroll_factor: 'Something went wrong on our side. Try again in a moment.',
} as const;
