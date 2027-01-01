/**
 * Calls for the list of employers' replies (T-1015). The API scopes every row to the signed-in person.
 * Nothing here reads a message: a row carries its category, the sender's domain and where it stands.
 */
import {
  callRoute,
  jobMailAddressChoose,
  jobMailAddressGet,
  jobMailCorrect,
  jobMailFilters,
  jobMailList,
  jobMailOpen,
  jobMailRejections,
  jobMailRelease,
  jobMailResume,
  jobMailSetupGet,
  jobMailSetupShow,
  jobMailSetupStart,
  jobMailSetupTest,
  JOB_MAIL_CORRECTIONS,
  type JobMailCorrection,
  type JobMailItem,
  type JobMailSetup,
  type JobMailText,
  type ReplyAddress,
} from '@autopilot/contracts';
import type { Call } from '../call.js';
import type { Outcome } from '../outcome.js';
import { LIST_PAGE_SIZE } from '../page-size.js';

export type { JobMailCorrection, JobMailItem, JobMailSetup, JobMailText, ReplyAddress };
export { JOB_MAIL_CORRECTIONS };

export function loadJobMail(call: Call): Promise<Outcome<readonly JobMailItem[]>> {
  return call(
    async (opts) =>
      (await callRoute(jobMailList, { query: { limit: LIST_PAGE_SIZE } }, opts)).items,
  );
}

/** One message as plain text; the API answers 404 when there is no copy to open or its 7 days are over. */
export function openJobMail(call: Call, id: string): Promise<Outcome<JobMailText>> {
  return call((opts) => callRoute(jobMailOpen, { params: { id } }, opts));
}

/** "That was wrong": the person picks the right category; the API undoes the old move and applies the new one. */
export function correctJobMail(
  call: Call,
  id: string,
  category: JobMailCorrection,
): Promise<Outcome<{ application: 'reverted' | 'moved' | 'kept' | 'none'; changed: boolean }>> {
  return call((opts) => callRoute(jobMailCorrect, { params: { id }, body: { category } }, opts));
}

/** Where employers' replies go now, and our addresses for the person. */
export function loadReplyAddress(call: Call): Promise<Outcome<ReplyAddress>> {
  return call((opts) => callRoute(jobMailAddressGet, {}, opts));
}

/** Changes new applications only: an application that is prepared keeps its address. */
export function chooseReplyAddress(
  call: Call,
  choice: ReplyAddress['choice'],
): Promise<Outcome<ReplyAddress>> {
  return call((opts) => callRoute(jobMailAddressChoose, { body: { choice } }, opts));
}

/** The Gmail filter file (T-501) for the person's +jobs address. */
export function loadFilterFile(
  call: Call,
): Promise<Outcome<{ fileName: 'mailFilters.xml'; xml: string }>> {
  return call((opts) => callRoute(jobMailFilters, {}, opts));
}

/** "Send it to me": held messages go on to the person's own mailbox (T-1016). */
export function releaseJobMail(
  call: Call,
  ids: readonly string[],
): Promise<Outcome<{ released: number }>> {
  return call((opts) => callRoute(jobMailRelease, { body: { ids: [...ids] } }, opts));
}

/** Rejections one by one, or one summary a week (T-1016). */
export function chooseRejectionMail(
  call: Call,
  mode: 'forward' | 'summary',
): Promise<Outcome<{ mode: 'forward' | 'summary' }>> {
  return call((opts) => callRoute(jobMailRejections, { body: { mode } }, opts));
}

/** Starts forwarding again after a pause (T-1016). */
export function resumeJobMail(call: Call): Promise<Outcome<{ resumed: true }>> {
  return call((opts) => callRoute(jobMailResume, { body: {} }, opts));
}

/** Where the person's Gmail set-up stands (T-1017). The answer never holds the code. */
export function loadMailSetup(call: Call): Promise<Outcome<JobMailSetup>> {
  return call((opts) => callRoute(jobMailSetupGet, {}, opts));
}

/** Opens a set-up for 30 minutes: Gmail is asked to forward to our address, and its code will be shown here. */
export function startMailSetup(call: Call): Promise<Outcome<JobMailSetup>> {
  return call((opts) => callRoute(jobMailSetupStart, { body: {} }, opts));
}

/** Gmail's confirmation code, once. Nothing keeps it: not the page, not a log, not a model. */
export function showMailSetupCode(call: Call): Promise<Outcome<{ code: string }>> {
  return call((opts) => callRoute(jobMailSetupShow, { body: {} }, opts));
}

/** "Send a test" to the person's +jobs address; the set-up then reads "works" when it comes back (T-1017). */
export function sendMailSetupTest(call: Call): Promise<Outcome<JobMailSetup>> {
  return call((opts) => callRoute(jobMailSetupTest, { body: {} }, opts));
}
