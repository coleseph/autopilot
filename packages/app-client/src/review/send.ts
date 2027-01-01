/**
 * Press Send in our app (T-1011 part 2, ADR-0042): the calls, the screen's model and its words,
 * shared by web and phone so both say and send the same thing.
 *
 * A statement to certify is agreed to only by the person's own tick on this screen. Nothing here
 * ticks one: `sendModel` starts with none agreed, and `pressSend` sends an agreement only for the
 * keys it is given.
 */
import {
  applicationsPressOffer,
  applicationsSendPress,
  callRoute,
  ApiError,
  type SendPressRefusal,
  type SendStatement,
  type SendView,
} from '@autopilot/contracts';
import type { Call } from '../call.js';
import type { Outcome } from '../outcome.js';

export type { SendStatement, SendView };

/** What the Send screen needs from the server; null when Send is not offered (nothing is shown). */
export function loadSendOffer(call: Call, applicationId: string): Promise<Outcome<SendView>> {
  return call((opts) => callRoute(applicationsPressOffer, { params: { applicationId } }, opts));
}

export type SendOutcome =
  | { readonly ok: true }
  | {
      readonly ok: false;
      readonly kind:
        | 'view_changed'
        | 'statement_not_agreed'
        | 'not_offered'
        | 'draft_changed'
        | 'needs_you_open'
        | 'cover_template_pending'
        | 'client_key_reused'
        | 'employer_confirm_needed'
        | 'state'
        | 'unavailable'
        | 'unconfirmed';
    };

const OWN = new Set([
  'view_changed',
  'statement_not_agreed',
  'draft_changed',
  'needs_you_open',
  'cover_template_pending',
  'client_key_reused',
  'employer_confirm_needed',
]);
const NOT_OFFERED: ReadonlySet<string> = new Set<SendPressRefusal | 'already_sent'>([
  'invalid',
  'system_not_covered',
  'sending_stopped',
  'route_closed',
  'terms',
  'form_not_ready',
  'answers_open',
  'needs_own_browser',
  'already_sent',
]);

/** Answers that mean the server looked at the press and stored nothing. */
const ANSWERED_NOTHING_STORED: ReadonlySet<string> = new Set([
  'unauthenticated',
  'step_up_required',
  'forbidden',
  'not_found',
  'invalid_request',
  'rate_limited',
]);

/**
 * A refusal of the press as a value the screen words; anything else is `unavailable` (the server
 * answered and stored nothing, or the call never left).
 */
export function sendOutcomeOf(err: unknown): SendOutcome {
  if (!(err instanceof ApiError) || err.body.error.code !== 'conflict')
    return { ok: false, kind: 'unavailable' };
  const first = err.body.error.details?.[0]?.code ?? '';
  if (OWN.has(first)) return { ok: false, kind: first as 'view_changed' };
  if (NOT_OFFERED.has(first)) return { ok: false, kind: 'not_offered' };
  return { ok: false, kind: 'state' };
}

/**
 * The press. `agreedKeys` are the statements the person ticked on this screen, and only those are
 * sent as agreed; the server refuses unless they are exactly the statements it showed.
 */
export function pressSend(
  call: Call,
  applicationId: string,
  view: Pick<SendView, 'draftVersion' | 'viewHash' | 'statements'>,
  agreedKeys: readonly string[],
  clientKey: string,
  withCoverTemplate = false,
): Promise<Outcome<SendOutcome>> {
  return call(async (opts): Promise<SendOutcome> => {
    if (view.viewHash === null || view.draftVersion === null)
      return { ok: false, kind: 'not_offered' };
    const agreed = new Set(agreedKeys);
    try {
      await callRoute(
        applicationsSendPress,
        {
          params: { applicationId },
          body: {
            clientKey,
            draftVersion: view.draftVersion,
            viewHash: view.viewHash,
            statements: view.statements
              .filter((s) => agreed.has(s.key))
              .map((s) => ({ key: s.key, hash: s.hash, agreed: true as const })),
            ...(withCoverTemplate ? { approveCoverTemplate: true } : {}),
          },
        },
        opts,
      );
      return { ok: true };
    } catch (err) {
      if (err instanceof ApiError && err.body.error.code === 'conflict') return sendOutcomeOf(err);
      // A refusal the server answered before storing anything is passed on. Anything else (no
      // answer, a timeout, a 5xx) may have come after the press was stored and the approval made,
      // so it is never worded "nothing was sent".
      if (err instanceof ApiError && ANSWERED_NOTHING_STORED.has(err.body.error.code)) throw err;
      return { ok: false, kind: 'unconfirmed' };
    }
  });
}

export interface SendModel {
  /** The Send section is shown at all. */
  readonly offered: boolean;
  /** The person already pressed Send for this application. */
  readonly pressed: boolean;
  readonly statements: readonly (SendStatement & { readonly agreed: boolean })[];
  /** Every statement is agreed and the review itself is ready. */
  readonly canSend: boolean;
  /** Why the button is off, in words; null when it is on. */
  readonly blocker: string | null;
  /** Why Send is not offered here, when the person can do something about it; else null. */
  readonly notice: string | null;
}

export const SEND_TEXT = {
  heading: 'Send it from here',
  lead: 'We send this application for you, exactly as it is on this page. One press covers this application and nothing else.',
  statementsLead: 'The form asks you to agree to the following. Only you can agree to it.',
  agree: 'I agree',
  button: 'Send',
  needAgreement: 'Agree to each statement above before sending.',
  notReady: 'This application is not ready to send yet.',
  pressed:
    'You pressed Send. We are sending it now; you will see the result under Applications. If the form has changed, nothing is sent and we ask you again.',
  done: 'Sent to our runner. You will see the result under Applications.',
} as const;

export const SEND_OUTCOME_TEXT: Record<Exclude<SendOutcome, { ok: true }>['kind'], string> = {
  view_changed:
    'Something on this page changed since you opened it. Nothing was sent. Reload and look again.',
  statement_not_agreed: 'Agree to each statement before sending. Nothing was sent.',
  not_offered:
    'Sending from here is not available for this application right now. Nothing was sent. You can still send it in your own browser.',
  draft_changed: 'This draft changed since you opened it. Reload the page and look again.',
  needs_you_open: 'Some answers still need you before this can be sent.',
  cover_template_pending: 'Approve your first cover letter for this profile first.',
  client_key_reused: 'That request was already used for something else. Reload and try again.',
  state: 'This application has already moved on. Reload the page to see where it is.',
  employer_confirm_needed:
    'This job is at an employer you excluded, or may be. Confirm the employer in the review first; nothing was sent.',
  unavailable: 'Sending is not available right now. Nothing was sent.',
  unconfirmed:
    'We could not confirm whether it was sent. Reload this page: it shows whether you pressed Send.',
};

/**
 * The Send section's model. `agreedKeys` is what the person has ticked so far: with none given,
 * no statement is agreed (never pre-ticked, T-1011 AC 4). `reviewReady` is the review screen's own
 * `canApprove`.
 */
export function sendModel(
  view: SendView | null,
  agreedKeys: readonly string[],
  reviewReady: boolean,
): SendModel {
  if (view === null)
    return {
      offered: false,
      pressed: false,
      statements: [],
      canSend: false,
      blocker: null,
      notice: null,
    };
  if (view.press !== null)
    return {
      offered: false,
      pressed: true,
      statements: [],
      canSend: false,
      blocker: null,
      notice: null,
    };
  if (!view.offered || view.viewHash === null)
    return {
      offered: false,
      pressed: false,
      statements: [],
      canSend: false,
      blocker: null,
      notice:
        view.refusal === 'employer_confirm_needed'
          ? SEND_OUTCOME_TEXT.employer_confirm_needed
          : null,
    };
  const agreed = new Set(agreedKeys);
  const statements = view.statements.map((s) => ({ ...s, agreed: agreed.has(s.key) }));
  const allAgreed = statements.every((s) => s.agreed);
  const blocker = !reviewReady ? SEND_TEXT.notReady : !allAgreed ? SEND_TEXT.needAgreement : null;
  return {
    offered: true,
    pressed: false,
    statements,
    canSend: blocker === null,
    blocker,
    notice: null,
  };
}
