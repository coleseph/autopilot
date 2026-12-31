/**
 * What an employer received through the app, when they opened it, and taking it back (T-969 part 4,
 * docs/design/T-969.md sections 6 and 7). Labels and dates only: the receipt never holds a value.
 */
import {
  ApiError,
  applicationsReceipt,
  applicationsWithdraw,
  callRoute,
  type ApplicationReceiptView,
  type ApplicationState,
} from '@autopilot/contracts';
import type { Call } from '../call.js';
import type { Outcome } from '../outcome.js';

export type Receipt = ApplicationReceiptView;

/** `not_found` when the application was not sent in the app. */
export function loadReceipt(call: Call, applicationId: string): Promise<Outcome<Receipt>> {
  return call((opts) => callRoute(applicationsReceipt, { params: { applicationId } }, opts));
}

export type WithdrawOutcome =
  { readonly ok: true } | { readonly ok: false; readonly kind: 'state' };

/** Closes the employer's copy and the application together. Asking again answers the same. */
export function withdrawApplication(
  call: Call,
  applicationId: string,
): Promise<Outcome<WithdrawOutcome>> {
  return call(async (opts): Promise<WithdrawOutcome> => {
    try {
      await callRoute(applicationsWithdraw, { params: { applicationId }, body: {} }, opts);
      return { ok: true };
    } catch (err) {
      if (err instanceof ApiError && err.body.error.code === 'conflict')
        return { ok: false, kind: 'state' };
      throw err;
    }
  });
}

/** Where an application that reached the employer can still be withdrawn; a test holds it to core's table. */
const WITHDRAWABLE: ReadonlySet<ApplicationState> = new Set([
  'submitted',
  'acknowledged',
  'assessment',
  'interview_requested',
  'interviewing',
  'ghosted',
]);

/** Withdraw is offered while the state machine allows it and the employer still has the copy. */
export function canWithdraw(state: ApplicationState, receipt: Receipt): boolean {
  return receipt.withdrawnAt === null && WITHDRAWABLE.has(state);
}

const day = (iso: string): string => iso.slice(0, 10);

/** Who sent it and when, whether it was opened, and whether it was taken back; one sentence each. */
export function receiptLines(r: Receipt): string[] {
  const who = r.sentBy === 'you' ? 'You sent this' : 'Autopilot sent this under your approval';
  return [
    `${who} to ${r.orgName} on ${day(r.sentAt)}.`,
    r.openedOn.length === 0
      ? 'The company has not opened it.'
      : `The company opened it on ${r.openedOn.join(', ')}.`,
    ...(r.withdrawnAt === null
      ? []
      : [`You took it back on ${day(r.withdrawnAt)}. The company can no longer open it.`]),
  ];
}

export const RECEIPT_HEADING = 'What you shared';
export const RECEIPT_LIST_LABEL = 'What the company received';
export const RECEIPT_UNAVAILABLE = 'What you shared cannot be shown right now. Try again later.';

/** T-969 condition 13, word for word. */
export const WITHDRAW_NOTE =
  'The employer can no longer open it. A copy they already downloaded is theirs.';
export const WITHDRAW_INTRO = 'This takes your application back and cannot be undone.';
export const WITHDRAWN = 'Taken back.';
export const WITHDRAW_TEXT = {
  state: 'This application can no longer be taken back. Reload the page to see where it is.',
  unavailable: 'We could not confirm that this was taken back. Reload the page to see where it is.',
} as const;
