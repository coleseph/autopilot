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
  JOB_MAIL_CORRECTIONS,
  type JobMailCorrection,
  type JobMailItem,
  type JobMailText,
  type ReplyAddress,
} from '@autopilot/contracts';
import type { Call } from '../call.js';
import type { Outcome } from '../outcome.js';
import { LIST_PAGE_SIZE } from '../page-size.js';

export type { JobMailCorrection, JobMailItem, JobMailText, ReplyAddress };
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
